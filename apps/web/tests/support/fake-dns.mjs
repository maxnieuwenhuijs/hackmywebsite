// A local stand-in for the DNS. The app is pointed at it with VERIFY_DNS_SERVER
// (honoured only by a local deployment that runs with HMW_TEST_STACK=1), so the
// DNS checks of domain verification run for real against records a test controls.
//
// DNS surface (UDP):
//   A, AAAA, TXT, NS and CNAME answers from an in-memory table.
//   A name that is not in the table answers NXDOMAIN. A name that is in the table
//   but has no record of the asked type answers an empty NOERROR.
//
// Test-only surface (HTTP on the control port):
//   GET    /__health                      -> { ok: true, names: n }
//   PUT    /__dns   { name, type, values } -> set the records of one name and type ([] removes them)
//   GET    /__dns?name=example.test        -> the records of one name, or of every name
//   DELETE /__dns?name=example.test        -> forget one name (and its www form is NOT touched), or everything
//   POST   /__dns/fail { name, mode, times } -> answer the next `times` queries for that name with
//                                             "servfail", "refused" or "timeout" (no answer at all)
//   GET    /__queries?name=example.test    -> every query received so far: [{ name, type, at }]

import dgram from "node:dgram";
import http from "node:http";

const TYPE = { A: 1, NS: 2, CNAME: 5, TXT: 16, AAAA: 28 };
const TYPE_NAME = Object.fromEntries(Object.entries(TYPE).map(([name, code]) => [code, name]));

function readName(message, start) {
  const labels = [];
  let offset = start;
  for (;;) {
    const length = message[offset];
    if (length === undefined) throw new Error("truncated name");
    if (length === 0) return { name: labels.join(".").toLowerCase(), end: offset + 1 };
    if (length & 0xc0) throw new Error("compressed question name");
    labels.push(message.subarray(offset + 1, offset + 1 + length).toString("latin1"));
    offset += 1 + length;
  }
}

function ipv4Bytes(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) throw new Error(`Bad IPv4 address ${address}`);
  return Buffer.from(parts);
}

function ipv6Bytes(address) {
  const [head, tail] = address.split("::");
  const groups = (part) => (part ? part.split(":") : []);
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? left.length !== 8 : missing < 0) throw new Error(`Bad IPv6 address ${address}`);
  const all = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right];
  const out = Buffer.alloc(16);
  all.forEach((group, index) => out.writeUInt16BE(parseInt(group, 16), index * 2));
  return out;
}

function txtBytes(value) {
  const data = Buffer.from(String(value), "utf8");
  const chunks = [];
  for (let offset = 0; offset < data.length || offset === 0; offset += 255) {
    const chunk = data.subarray(offset, offset + 255);
    chunks.push(Buffer.from([chunk.length]), chunk);
    if (data.length === 0) break;
  }
  return Buffer.concat(chunks);
}

function nameBytes(name) {
  const labels = String(name).split(".").map((label) => Buffer.from(label, "latin1"));
  if (labels.some((label) => label.length < 1 || label.length > 63)) throw new Error(`Bad name ${name}`);
  return Buffer.concat([...labels.flatMap((label) => [Buffer.from([label.length]), label]), Buffer.from([0])]);
}

function rdata(type, value) {
  if (type === "A") return ipv4Bytes(value);
  if (type === "AAAA") return ipv6Bytes(value);
  if (type === "NS" || type === "CNAME") return nameBytes(value);
  return txtBytes(value);
}

function answer(query, questionEnd, { rcode = 0, records = [], type }) {
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  const flags = 0x8000 | (query.readUInt16BE(2) & 0x7900) | 0x0400 | 0x0080 | rcode;
  header.writeUInt16BE(flags, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  const parts = [header, query.subarray(12, questionEnd)];
  for (const value of records) {
    const data = rdata(type, value);
    const record = Buffer.alloc(12);
    record.writeUInt16BE(0xc00c, 0); // the name of the question
    record.writeUInt16BE(TYPE[type], 2);
    record.writeUInt16BE(1, 4); // class IN
    record.writeUInt32BE(0, 6); // TTL 0: never cache
    record.writeUInt16BE(data.length, 10);
    parts.push(record, data);
  }
  return Buffer.concat(parts);
}

export function startFakeDns({ port = 0, controlPort = 0, quiet = true } = {}) {
  /** name -> { A: [...], AAAA: [...], TXT: [...], NS: [...], CNAME: [...] } */
  const table = new Map();
  /** name -> { mode, times } */
  const failures = new Map();
  const queries = [];

  const normal = (name) => String(name || "").trim().toLowerCase().replace(/\.$/, "");

  function set(name, type, values) {
    const key = normal(name);
    const kind = String(type || "").toUpperCase();
    if (!TYPE[kind]) throw new Error(`Unsupported record type ${type}`);
    const list = (Array.isArray(values) ? values : [values]).filter((value) => value !== undefined && value !== null).map(String);
    for (const value of list) rdata(kind, value); // validate now, not when a query arrives
    const entry = table.get(key) || {};
    if (list.length) entry[kind] = list;
    else delete entry[kind];
    if (Object.keys(entry).length) table.set(key, entry);
    else table.delete(key);
  }

  function remove(name) {
    if (name === undefined) {
      table.clear();
      failures.clear();
    } else {
      table.delete(normal(name));
      failures.delete(normal(name));
    }
  }

  function fail(name, mode = "servfail", times = 1) {
    if (!["servfail", "refused", "timeout"].includes(mode)) throw new Error(`Unknown failure mode ${mode}`);
    failures.set(normal(name), { mode, times: Number(times) > 0 ? Number(times) : 1 });
  }

  const socket = dgram.createSocket("udp4");
  socket.on("message", (message, remote) => {
    try {
      if (message.length < 12 || message.readUInt16BE(4) < 1) return;
      const { name, end } = readName(message, 12);
      const typeCode = message.readUInt16BE(end);
      const type = TYPE_NAME[typeCode];
      const questionEnd = end + 4;
      queries.push({ name, type: type || `TYPE${typeCode}`, at: Date.now() });
      if (queries.length > 5000) queries.splice(0, 1000);

      const failure = failures.get(name);
      if (failure) {
        failure.times -= 1;
        if (failure.times <= 0) failures.delete(name);
        if (failure.mode === "timeout") return;
        const rcode = failure.mode === "refused" ? 5 : 2;
        return void socket.send(answer(message, questionEnd, { rcode }), remote.port, remote.address);
      }

      const entry = table.get(name);
      if (!entry) return void socket.send(answer(message, questionEnd, { rcode: 3 }), remote.port, remote.address);
      const records = type ? entry[type] || [] : [];
      socket.send(answer(message, questionEnd, { records, type }), remote.port, remote.address);
    } catch (error) {
      if (!quiet) console.error(`[fake-dns] ${error instanceof Error ? error.message : error}`);
    }
  });

  function json(res, status, body) {
    const payload = JSON.stringify(body);
    // "connection: close": a test client must never reuse a socket this server is about to time out.
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), connection: "close" });
    res.end(payload);
  }

  async function readJson(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  }

  const control = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/__health") return json(res, 200, { ok: true, names: table.size, port: socket.address().port });
      if (url.pathname === "/__dns") {
        const name = url.searchParams.get("name");
        if (req.method === "GET") return json(res, 200, name ? { name: normal(name), records: table.get(normal(name)) || null } : { names: Object.fromEntries(table) });
        if (req.method === "DELETE") {
          remove(name === null ? undefined : name);
          return json(res, 200, { ok: true });
        }
        if (req.method === "PUT") {
          const body = await readJson(req);
          set(body.name, body.type, body.values ?? []);
          return json(res, 200, { ok: true, name: normal(body.name), records: table.get(normal(body.name)) || null });
        }
      }
      if (req.method === "POST" && url.pathname === "/__dns/fail") {
        const body = await readJson(req);
        fail(body.name, body.mode, body.times);
        return json(res, 200, { ok: true });
      }
      if (req.method === "GET" && url.pathname === "/__queries") {
        const name = url.searchParams.get("name");
        return json(res, 200, { queries: name ? queries.filter((query) => query.name === normal(name)) : queries });
      }
      return json(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
    } catch (error) {
      return json(res, 400, { error: error instanceof Error ? error.message : "error" });
    }
  });

  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    control.once("error", reject);
    socket.bind(port, "127.0.0.1", () => {
      control.listen(controlPort, "127.0.0.1", () => {
        const bound = socket.address().port;
        const boundControl = control.address().port;
        if (!quiet) console.log(`[fake-dns] answering on udp://127.0.0.1:${bound}, control on http://127.0.0.1:${boundControl}`);
        resolve({
          port: bound,
          controlPort: boundControl,
          server: `127.0.0.1:${bound}`,
          controlUrl: `http://127.0.0.1:${boundControl}`,
          set,
          remove,
          fail,
          queries,
          close: () =>
            new Promise((done) => {
              control.close(() => socket.close(() => done()));
              control.closeAllConnections?.();
            }),
        });
      });
    });
  });
}

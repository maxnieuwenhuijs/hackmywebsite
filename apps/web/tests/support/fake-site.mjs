// A local stand-in for customer websites, served over real HTTPS. Together with
// fake-dns.mjs it lets the file and meta-tag checks of domain verification run for
// real: the app resolves a test hostname to 127.0.0.1, connects to this server on
// VERIFY_HTTPS_PORT, and validates a certificate that is signed by a throwaway
// authority created at start-up (its public certificate is written to caFile, which
// the app trusts through VERIFY_CA_FILE). All of that is honoured only by a local
// deployment that runs with HMW_TEST_STACK=1.
//
// HTTPS surface: whatever a test configured for a host and path. Anything else is a 404.
//
// Test-only surface (HTTP on the control port):
//   GET    /__health                         -> { ok: true, caFile }
//   GET    /__ca                             -> the authority certificate (PEM)
//   PUT    /__site { host, path, ...route }  -> configure one path of one host. route:
//            status (200), headers ({}), body (""), location (redirect target),
//            sizeBytes (send that many bytes instead of body), delayMs (wait before answering),
//            hang (never answer), drip (send the headers, then one byte per second forever)
//   PUT    /__site/tls { host, mode }        -> "ok" (default), "mismatch" (certificate for another name)
//                                               or "untrusted" (certificate from an unknown authority)
//   DELETE /__site?host=example.test         -> forget one host, or every host
//   GET    /__requests?host=example.test     -> every request received: [{ host, path, method, userAgent, at }]
//   DELETE /__requests                       -> clear that log
//
// No dependency and no openssl: certificates are built here with node:crypto.

import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import tls from "node:tls";

// ------------------------------------------------------------ minimal X.509

const der = {
  length(size) {
    if (size < 0x80) return Buffer.from([size]);
    const bytes = [];
    for (let rest = size; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  },
  tlv(tag, content) {
    return Buffer.concat([Buffer.from([tag]), der.length(content.length), content]);
  },
  seq: (...items) => der.tlv(0x30, Buffer.concat(items)),
  set: (...items) => der.tlv(0x31, Buffer.concat(items)),
  int(bytes) {
    let value = Buffer.from(bytes);
    while (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) value = value.subarray(1);
    if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]);
    return der.tlv(0x02, value);
  },
  oid(dotted) {
    const arcs = dotted.split(".").map(Number);
    const bytes = [arcs[0] * 40 + arcs[1]];
    for (const arc of arcs.slice(2)) {
      const group = [arc & 0x7f];
      for (let rest = arc >> 7; rest > 0; rest >>= 7) group.unshift((rest & 0x7f) | 0x80);
      bytes.push(...group);
    }
    return der.tlv(0x06, Buffer.from(bytes));
  },
  utf8: (text) => der.tlv(0x0c, Buffer.from(text, "utf8")),
  utcTime(date) {
    const two = (value) => String(value).padStart(2, "0");
    const text = `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`;
    return der.tlv(0x17, Buffer.from(text, "ascii"));
  },
  bitString: (bytes, unusedBits = 0) => der.tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes])),
  octetString: (bytes) => der.tlv(0x04, bytes),
  bool: (value) => der.tlv(0x01, Buffer.from([value ? 0xff : 0x00])),
  explicit: (number, content) => der.tlv(0xa0 | number, content),
  implicitPrimitive: (number, content) => der.tlv(0x80 | number, content),
};

const OID = {
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  subjectAltName: "2.5.29.17",
  extKeyUsage: "2.5.29.37",
  serverAuth: "1.3.6.1.5.5.7.3.1",
};

const signatureAlgorithm = der.seq(der.oid(OID.ecdsaWithSha256));
const nameOf = (commonName) => der.seq(der.set(der.seq(der.oid(OID.commonName), der.utf8(commonName))));
const extension = (oid, critical, value) => der.seq(der.oid(oid), ...(critical ? [der.bool(true)] : []), der.octetString(value));
const pem = (label, bytes) => `-----BEGIN ${label}-----\n${bytes.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ${label}-----\n`;

function buildCertificate({ subject, issuer, publicKey, signingKey, extensions, days }) {
  const now = Date.now();
  const tbs = der.seq(
    der.explicit(0, der.int([2])), // version 3
    der.int(Buffer.concat([Buffer.from([0x01]), randomBytes(8)])),
    signatureAlgorithm,
    nameOf(issuer),
    der.seq(der.utcTime(new Date(now - 60 * 60 * 1000)), der.utcTime(new Date(now + days * 24 * 60 * 60 * 1000))),
    nameOf(subject),
    publicKey.export({ type: "spki", format: "der" }),
    der.explicit(3, der.seq(...extensions)),
  );
  const signature = sign("sha256", tbs, signingKey);
  return pem("CERTIFICATE", der.seq(tbs, signatureAlgorithm, der.bitString(signature)));
}

function createAuthority(commonName) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const certificate = buildCertificate({
    subject: commonName,
    issuer: commonName,
    publicKey,
    signingKey: privateKey,
    days: 30,
    extensions: [
      extension(OID.basicConstraints, true, der.seq(der.bool(true))),
      extension(OID.keyUsage, true, der.bitString(Buffer.from([0x06]), 1)), // keyCertSign, cRLSign
    ],
  });
  return { commonName, privateKey, certificate };
}

function createLeaf(authority, publicKey, names) {
  return buildCertificate({
    subject: names[0],
    issuer: authority.commonName,
    publicKey,
    signingKey: authority.privateKey,
    days: 14,
    extensions: [
      extension(OID.basicConstraints, true, der.seq()),
      extension(OID.keyUsage, true, der.bitString(Buffer.from([0x80]), 7)), // digitalSignature
      extension(OID.extKeyUsage, false, der.seq(der.oid(OID.serverAuth))),
      extension(OID.subjectAltName, false, der.seq(...names.map((name) => der.implicitPrimitive(2, Buffer.from(name, "ascii"))))),
    ],
  });
}

// ------------------------------------------------------------------- server

export async function startFakeSite({ port = 0, controlPort = 0, caFile = null, quiet = true } = {}) {
  const authority = createAuthority("hackmywebsite test authority");
  const stranger = createAuthority("an authority nobody trusts");
  const leafKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const leafKeyPem = leafKeys.privateKey.export({ type: "pkcs8", format: "pem" });
  createPrivateKey(leafKeyPem); // fail early if the key cannot be read back

  if (caFile) {
    fs.mkdirSync(path.dirname(caFile), { recursive: true });
    fs.writeFileSync(caFile, authority.certificate);
  }

  /** host -> Map(path -> route) */
  const sites = new Map();
  /** host -> "ok" | "mismatch" | "untrusted" */
  const tlsModes = new Map();
  const contexts = new Map();
  const requests = [];

  const normal = (host) => String(host || "").trim().toLowerCase().replace(/\.$/, "");

  function contextFor(servername) {
    const host = normal(servername) || "localhost";
    const mode = tlsModes.get(host) || "ok";
    const key = `${mode}:${host}`;
    if (!contexts.has(key)) {
      const certificate =
        mode === "mismatch"
          ? createLeaf(authority, leafKeys.publicKey, ["another-name.invalid"])
          : createLeaf(mode === "untrusted" ? stranger : authority, leafKeys.publicKey, [host]);
      contexts.set(key, tls.createSecureContext({ key: leafKeyPem, cert: certificate }));
    }
    return contexts.get(key);
  }

  function set(host, routePath, route = {}) {
    const key = normal(host);
    if (!key) throw new Error("host is required");
    if (!sites.has(key)) sites.set(key, new Map());
    sites.get(key).set(routePath || "/", route);
  }

  function setTls(host, mode = "ok") {
    if (!["ok", "mismatch", "untrusted"].includes(mode)) throw new Error(`Unknown TLS mode ${mode}`);
    tlsModes.set(normal(host), mode);
  }

  function remove(host) {
    if (host === undefined) {
      sites.clear();
      tlsModes.clear();
      contexts.clear();
    } else {
      sites.delete(normal(host));
      tlsModes.delete(normal(host));
    }
  }

  const open = new Set();

  const site = https.createServer(
    { key: leafKeyPem, cert: createLeaf(authority, leafKeys.publicKey, ["localhost"]), SNICallback: (servername, done) => done(null, contextFor(servername)) },
    (req, res) => {
      const host = normal((req.headers.host || "").replace(/:\d+$/, ""));
      const url = new URL(req.url || "/", `https://${host || "localhost"}`);
      requests.push({ host, path: url.pathname, method: req.method, userAgent: req.headers["user-agent"] || "", at: Date.now() });
      if (requests.length > 5000) requests.splice(0, 1000);
      if (!quiet) console.log(`[fake-site] ${req.method} https://${host}${url.pathname}`);

      const route = sites.get(host)?.get(url.pathname);
      if (!route) {
        res.writeHead(404, { "content-type": "text/plain" });
        return void res.end("Not found");
      }
      const respond = () => {
        if (route.hang) return; // hold the connection until the client gives up
        const headers = { "content-type": "text/plain; charset=utf-8", ...(route.headers || {}) };
        if (route.location) {
          res.writeHead(route.status || 302, { ...headers, location: route.location });
          return void res.end();
        }
        if (route.drip) {
          res.writeHead(route.status || 200, headers);
          const timer = setInterval(() => res.write("x"), 1000);
          res.on("close", () => clearInterval(timer));
          return;
        }
        if (route.sizeBytes) {
          res.writeHead(route.status || 200, headers);
          const chunk = Buffer.alloc(64 * 1024, "a");
          let left = Number(route.sizeBytes);
          const pump = () => {
            while (left > 0) {
              const part = left >= chunk.length ? chunk : chunk.subarray(0, left);
              left -= part.length;
              if (!res.write(part)) return void res.once("drain", pump);
            }
            res.end();
          };
          res.on("error", () => undefined);
          return void pump();
        }
        res.writeHead(route.status || 200, headers);
        res.end(route.body ?? "");
      };
      if (route.delayMs) setTimeout(respond, Number(route.delayMs));
      else respond();
    },
  );
  site.on("connection", (socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  site.on("tlsClientError", () => undefined);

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
      if (req.method === "GET" && url.pathname === "/__health") return json(res, 200, { ok: true, hosts: sites.size, caFile, port: site.address().port });
      if (req.method === "GET" && url.pathname === "/__ca") {
        res.writeHead(200, { "content-type": "application/x-pem-file" });
        return void res.end(authority.certificate);
      }
      if (req.method === "PUT" && url.pathname === "/__site") {
        const { host, path: routePath, ...route } = await readJson(req);
        set(host, routePath, route);
        return json(res, 200, { ok: true });
      }
      if (req.method === "PUT" && url.pathname === "/__site/tls") {
        const body = await readJson(req);
        setTls(body.host, body.mode);
        return json(res, 200, { ok: true });
      }
      if (req.method === "DELETE" && url.pathname === "/__site") {
        const host = url.searchParams.get("host");
        remove(host === null ? undefined : host);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/__requests") {
        if (req.method === "DELETE") {
          requests.length = 0;
          return json(res, 200, { ok: true });
        }
        if (req.method === "GET") {
          const host = url.searchParams.get("host");
          return json(res, 200, { requests: host ? requests.filter((request) => request.host === normal(host)) : requests });
        }
      }
      return json(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
    } catch (error) {
      return json(res, 400, { error: error instanceof Error ? error.message : "error" });
    }
  });

  return new Promise((resolve, reject) => {
    site.once("error", reject);
    control.once("error", reject);
    site.listen(port, "127.0.0.1", () => {
      control.listen(controlPort, "127.0.0.1", () => {
        const bound = site.address().port;
        const boundControl = control.address().port;
        if (!quiet) console.log(`[fake-site] https on 127.0.0.1:${bound}, control on http://127.0.0.1:${boundControl}`);
        resolve({
          port: bound,
          controlPort: boundControl,
          controlUrl: `http://127.0.0.1:${boundControl}`,
          caPem: authority.certificate,
          caFile,
          set,
          setTls,
          remove,
          requests,
          close: () =>
            new Promise((done) => {
              for (const socket of open) socket.destroy();
              control.closeAllConnections?.();
              control.close(() => site.close(() => done()));
            }),
        });
      });
    });
  });
}

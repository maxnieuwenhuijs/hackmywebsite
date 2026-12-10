# Our own nuclei templates

The official nuclei templates cover publicly known vulnerabilities. This folder holds the
checks we wrote ourselves: things an agent found on a real engagement that are likely to
exist on other sites too. Every scan runs them next to the official set, so each engagement
makes the next one better.

## When to add a template

Add one when all of these hold:

- an agent proved the finding by hand, with a request and a response;
- the same fault can exist on other sites (a product, a plugin, a common mistake), not only
  in one customer's own code;
- the official templates do not already catch it (`grep -ril "<keyword>" $HMW_NUCLEI_TEMPLATES`).

## Rules

- **Nothing from a customer.** No host name, path, token, parameter value or response text
  that identifies the site where the fault was found. A template describes the fault, not
  the customer.
- **Read-only.** GET or HEAD, or a POST that cannot change anything. No template may create,
  change or delete data on the target.
- **Prove it, do not guess.** Match on something only the fault produces (a file signature,
  a specific response body), never on a status code alone. A false positive in a paid report
  costs more than a missed finding.
- File name and `id` start with `hmw-`, and `tags` contains `hmw`.
- Set `severity` honestly and write `description` and `remediation` for a site owner, in
  plain language.

## Check a template before committing

```
nuclei -t nuclei-templates-custom -validate
nuclei -u http://127.0.0.1:<lab port> -t nuclei-templates-custom/<file>.yaml
```

Run the second line against one of the labs in `labs/` or another target you own: once
where the fault exists (it must match) and once where it does not (it must stay silent).

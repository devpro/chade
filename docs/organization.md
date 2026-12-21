# Organization

An organization can share its incidents, the vulnerabilities it accepts and its common settings with all its machines, through an API that it runs.
It is optional: without it, chade makes no such call, and works the same.

## Set it

```bash
chade config set organization.url https://chade.example.org
chade config set organization.tokenFile ~/.chade/organization-token
chmod 600 ~/.chade/organization-token
```

Key         | Content
------------|---------------------------------------------------------------------------------------------
`url`       | Address of the API, `https://`, or `http://` for an API on this machine
`tokenFile` | File that holds the token, which chade refuses when other users can read it on Linux

The variable `CHADE_ORGANIZATION_TOKEN` gives the token in place of the file, for a script.
The token is never in the configuration, nor in the copy of the answers.

`chade config unset organization` goes back to the local configuration alone.

## When chade asks

`chade scan`, `chade alerts` and `chade inventory` ask the API when they start, and so do the runs of the web interface.
The last answers are kept in `organization.json`, beside the [configuration](configuration.md).
The copy is used when the API does not answer, when an answer is not valid, and with `chade scan --offline`.
The scan then says so under Scanners, with the date of the copy.

The API receives the token and the IP address of the machine, and nothing about what is installed: chade compares everything on the machine.

## Incidents

The [incidents](scan.md#incidents) of the organization are added to those of the configuration.

## Exceptions

An exception accepts one vulnerability until a day, with a reason.

- The finding leaves every count and every alert, and shows apart, in `chade scan` and on the Accepted tab of the Security page.
- It counts again after the last day, in UTC, without a new scan.
- An exception applies where its identifier, and its package, its version and its images when it has them, match.
- A pattern of images takes `*`, and is compared with the names that Docker gives, `ghcr.io/owner/*` for example.
- A malicious package is accepted only by an exception that names its package and its version.

## Policy

The organization says for each section what the local configuration changes:

Policy     | Incidents                                                   | `scan`                                                       | `inventory.tools`
-----------|-------------------------------------------------------------|--------------------------------------------------------------|-------------------------------------------------
`allow`    | Both, the local one when they have the same `id`            | The local value of a key, that of the organization otherwise | Both, the local one when they have the same name
`stricter` | Both, that of the organization when they have the same `id` | The lowest `unusedDays`, and only the parts that both skip   | Those of the organization
`deny`     | Those of the organization                                   | Those of the organization                                    | Those of the organization

A key of `scan` that the organization does not set keeps its local value, and its default value with `deny`.
The options of a command, such as `chade scan --packages`, always apply.
A user who controls the machine can remove the organization from the configuration, so the policy prevents mistakes and does not enforce a rule.

## API

Any server that answers these three routes works, with the token in `Authorization: Bearer <token>`.
An `ETag` is optional, and spares an answer that did not change.

Route                | Answer
---------------------|------------------------------------------------------------------------------------------------------------
`GET /v1/incidents`  | A section, its values being a list of `id`, `publishers`, `from`, `to` and `reference`
`GET /v1/exceptions` | A section, its values being a list of `id`, `until`, `reason`, `package`, `version` and `images`
`GET /v1/config`     | Two sections, `scan` with `unusedDays` and `skip`, and `inventory` with `tools`, each a `name` and a `github`

A section holds its policy and its values:

```json
{
  "override": "allow",
  "values": [
    {
      "id": "CVE-2026-17106",
      "until": "2027-01-31",
      "reason": "no release of the tool has the fix yet",
      "images": ["ghcr.io/owner/*"]
    }
  ]
}
```

chade ignores a key that it does not know, and never runs anything that the API gives.

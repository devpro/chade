# Compliance

`chade compliance` compares the systems and the repositories of the machine with a set of rules, without changing anything.
The [Compliance page](web-interface.md#compliance) of the web interface shows the same result.

```bash
chade compliance
chade compliance --json
```

It reads the files that git tracks, the settings of the systems, and the last [scan](scan.md), [inventory](inventory.md) and measure of the disk.
It takes seconds, needs no right of an administrator, and asks no registry.

## Result

State     | Meaning
----------|-------------------------------------------------------------------------------------------------------
Compliant | The rule is followed
To fix    | It is not, and the result gives each fact with its file
Unknown   | Something could not be read, such as an image named by a variable, or there is no scan or inventory yet

A rule counts only the repositories it applies to: one without a Dockerfile is not in the count of the non-root images.
An unknown repository is in the count, and is not a compliant one.

## Score

The score of the workstation is the share of its checks that are compliant, one check being one rule on one system or one repository.
Each check has the same weight, and an unknown one is not compliant.
The score is rounded down, so 100% means that nothing is left.

The same score is given for each system, for all the repositories together, and for each repository, the lowest first.

## Rules of a system

Rule                  | Compliant when                                                                                          | Read from
----------------------|---------------------------------------------------------------------------------------------------------|------------------
Security updates      | Every security update of the system is installed                                                        | Scan
Runtimes              | No Node.js of the system has a critical or high vulnerability                                           | Scan
Installed packages    | No package installed for the user is malicious or has a critical vulnerability                          | Scan
Packages on hold      | No package is [left out of the upgrades](inventory.md#packages-on-hold)                                 | Inventory
One copy of each tool | No tool has [several copies](inventory.md#copies), on Linux only                                        | Inventory
Provisioned tools     | Each tool that [Puppet](provisioning.md) manages has the version that its data asks for                 | Inventory
Firewall              | The firewall of Windows is on for the domain, private and public networks                               | Windows registry
Secure Boot           | The machine starts only a signed system                                                                 | Windows registry
User Account Control  | Windows asks before a program gets the rights of an administrator                                       | Windows registry
Private SSH keys      | Only the user reads the private keys of `~/.ssh`, on Linux only                                         | File permissions
Stored passwords      | `~/.git-credentials` and `~/.docker/config.json` keep no password or token, on Linux only               | These files
Free disk space       | At least 10% of the disk is free                                                                        | Last `chade disk`
Recent checks         | The last scan and the last inventory are less than 7 days old                                           | Scan, inventory
Recent snapshot       | The store has a snapshot of the system from the last 30 days, when there is a [store](configuration.md) | Store

The content of a key, a password or a token is never in the result.
What the [organization](organization.md#exceptions) accepts until a day counts as fixed.

## Rules of a repository

Rule                    | Compliant when                                                                                                                   | Read from
------------------------|----------------------------------------------------------------------------------------------------------------------------------|--------------------------------------
Shared pipelines        | Each CI platform of the repository uses a [shared part](#ci-platforms)                                                           | Pipelines
Pinned references       | Each part of a pipeline that comes from another repository is named by a full commit hash                                        | Pipelines
Limited tokens          | Each GitHub workflow sets the permissions of its token, for all its jobs or for each, and none gives every one                   | GitHub workflows
Safe scripts            | No GitHub workflow puts a text that anyone can send in a script, or checks out a pull request with the secrets of the repository | GitHub workflows
Recommended images      | Each image is [official or recommended](#images)                                                                                 | Compose files, pipelines
Recommended base images | Each image that a stage starts from is [official or recommended](#images)                                                        | Dockerfiles
Versioned images        | Each image has a digest, or a tag other than `latest`                                                                            | Compose files, pipelines, Dockerfiles
Non-root images         | The last stage of each Dockerfile, or the stage it starts from, sets a user other than root                                      | Dockerfiles
Locked dependencies     | Each `package.json`, `composer.json` and `Gemfile` with dependencies has a lock file, beside it or in a folder above             | Manifests
Tracked secrets         | git tracks no private key and no state of Terraform                                                                              | Tracked files
Remote                  | The repository has a remote, so its commits are not on this machine alone                                                        | git
Repository packages     | No package installed in the repository is malicious or has a critical vulnerability                                              | Scan
Vulnerability fixes     | No dependency has an update that fixes a known vulnerability                                                                     | Inventory

- The owner of a repository is the one of its remote, `origin` or the only one.
- A repository that shares its pipelines still lists the jobs that have steps of their own only.
- A Dockerfile that sets no user is to fix, even when its base image sets one, as chade does not read the base image.
- A variable of a Dockerfile or of a compose file takes its default value.
- The folders `node_modules`, `vendor`, `fixtures` and `testdata` are left out.
- A workflow that only others call is left out of the limited tokens, because it gets the permissions of its caller.
- Tracked secrets looks for whole files, and a secret inside another file is for a scanner such as gitleaks.

## CI platforms

The same rules read each platform, and a repository with two platforms has to share on both.

Platform       | Files                                                                                         | Shared part                                                         | Pinned by
---------------|-----------------------------------------------------------------------------------------------|---------------------------------------------------------------------|--------------------------------------------------
GitHub Actions | `.github/workflows`, `action.yml`                                                             | A reusable workflow, or an action of the repository or of its owner | The commit after `@`
GitLab CI      | `.gitlab-ci.yml`, the files of the repository that it includes, the components of `templates` | A component, or a file of another project                           | The commit after `@`, or the `ref` of the project

In GitLab CI:

- An include of a file of the same repository is read, and is not a shared part.
- A template of GitLab has no version to pin, so no rule counts it.
- An include of an address is to fix, unless it has an `integrity` hash.
- The jobs and the images that a component or another project brings are not read, because they are not in the repository.
- A variable takes the value that the file gives it.
  An image named by a variable of the project or of the group is unknown.

Azure Pipelines is not read.

## Images

The official images are those of Docker Hub without an owner, such as `node`, and those of these registries:

Pattern                        | Publisher
-------------------------------|---------------------
`mcr.microsoft.com/*`          | Microsoft
`registry.access.redhat.com/*` | Red Hat
`registry.suse.com/*`          | SUSE
`registry.k8s.io/*`            | Kubernetes
`gcr.io/distroless/*`          | Google, distroless
`cgr.dev/chainguard/*`         | Chainguard

The images of the owner of the repository, `ghcr.io/<owner>/` on GitHub and `registry.gitlab.com/<owner>/` on GitLab, are recommended as well.
The configuration recommends others:

```bash
chade config add compliance.images 'grafana/*' hashicorp/terraform
chade config add compliance.baseImages node 'registry.suse.com/bci/*'
chade config add compliance.skip ~/repos/training ~/repos/app/samples
```

Key          | Content
-------------|-------------------------------------------------------------------------------------------------------
`images`     | Images recommended on top of the official ones
`baseImages` | The only images that a Dockerfile starts from, in place of the official and recommended ones when set
`skip`       | Repositories, or folders in or above them, that no rule reads

An image is given by its name without a tag, and `*` stands for any text.

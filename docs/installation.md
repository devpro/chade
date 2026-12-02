# Installation

chade needs Node.js 24 or later and git, on Linux, WSL or Windows 11.

## From npmjs.org

```bash
npm install --global @devprofr/chade
chade --version
```

The same command installs a newer version over the one installed.

The running server of the web interface keeps the version that started it, and `chade ui` replaces it with the new one.

## From GitHub Packages

The same package is on GitHub Packages as `@devpro/chade`, for a machine that cannot reach npmjs.org, behind a corporate proxy for instance.

1. Create a GitHub token, a classic one, with the `read:packages` scope.

2. Give npm the registry and the token, which go to `~/.npmrc`:

   ```bash
   npm config set @devpro:registry https://npm.pkg.github.com
   npm config set //npm.pkg.github.com/:_authToken <token>
   ```

3. Install chade:

   ```bash
   npm install --global @devpro/chade
   chade --version
   ```

The command is `chade` for both packages.

## Optional tools

chade works without them, and says what it leaves out when one is missing:

- [gitleaks](https://github.com/gitleaks/gitleaks) scans each snapshot before `chade snapshot` commits it.
- [osv-scanner](https://github.com/google/osv-scanner), [Trivy](https://trivy.dev/) or [Grype](https://github.com/anchore/grype) read the packages for `chade scan`, as [packages and images](scan.md) says.

## Uninstall

```bash
chade daemon stop
npm uninstall --global @devprofr/chade
```

The configuration and the saved results stay in `~/.chade`, and the store stays where it is.

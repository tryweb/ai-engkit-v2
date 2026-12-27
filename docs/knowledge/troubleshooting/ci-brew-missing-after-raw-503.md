# CI `brew: command not found` After a Transient Homebrew Installer 503

## Context

The V2 release CI builds the image in `Build V2 Image`, saves it, and the
`V2 Integration Tests` job boots the dev stack with `--no-build`. The dev env
sets `BREW_PACKAGES="go"`, so `entrypoint.d/01-install-packages.sh` runs
`brew install ...` on every start.

## Problem

CI run `52033367636`, job `160886949993` failed at `Wait for V2 services` with
repeated logs:

```text
/entrypoint.d/01-install-packages.sh: line 23: brew: command not found
```

The build job itself was green. Its log showed the Homebrew installer fetch:

```text
#14 [ 8/53] RUN curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh | bash
#14 0.110 curl: (22) The requested URL returned error: 503
#14 DONE 0.1s
```

## Solution

Download installer scripts to a file, execute them, and verify the resulting
binary instead of piping `curl` into `bash`:

```dockerfile
RUN curl -fsSL --retry 5 --retry-delay 2 --retry-all-errors \
        https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh \
        -o /tmp/homebrew-install.sh && \
    bash /tmp/homebrew-install.sh && \
    rm -f /tmp/homebrew-install.sh && \
    test -x /home/linuxbrew/.linuxbrew/bin/brew
```

Apply the same pattern to the Bun installer, and keep the build-time gate
checking `brew --version` and the pinned `bun --version`.

## Why It Works

In `/bin/sh -c` (Docker `RUN`), the pipeline exit status is the last command's
status. `curl -f` failed on HTTP 503, but `bash` read an empty script and
exited 0, so Docker cached a successful layer without Homebrew. The image then
built, uploaded, and only failed at container startup when `BREW_PACKAGES` was
processed. Writing the download first makes the `&&` chain stop on curl's
nonzero status; `--retry` absorbs transient 503s, and the post-install checks
fail the build loudly if the installer still did not produce the tool.

## Evidence

- `gh run view 52033367636 --job 160884889354 --log` showed build step #14:
  `curl: (22) The requested URL returned error: 503` followed by `DONE 0.1s`;
  the `Build V2 Image` job still reported success.
- `gh run view 52033367636 --job 160886949993 --log-failed` showed the dev and
  admin containers repeatedly failing at
  `/entrypoint.d/01-install-packages.sh: line 23: brew: command not found`.
- After the fix, `docker compose --env-file .env.dev -f docker-compose.dev.yml
  build ai-dev` succeeded and the image gate/`brew --version` returned
  `Homebrew 7.0.22` with Bun `1.5.0`.

## Related Files

- `Dockerfile`
- `entrypoint.d/01-install-packages.sh`
- `.github/workflows/ci.yml`

## Tags

`ci` `docker` `homebrew` `curl` `pipefail` `build-fail-open`

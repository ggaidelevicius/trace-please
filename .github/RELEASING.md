# Releasing Trace Please

Pushes to `main` and manual runs of [Publish to npm](workflows/publish.yml)
test and pack the library without publishing. Only a pushed stable tag such as
`v1.2.3` can release the package. The tag must match `package.json` and its
commit must be on `main`.

From a clean, up-to-date `main`, choose the version bump and push the new
commit and its tag together. For a patch release, run

```sh
tag=$(npm version patch) && git push --atomic origin main "refs/tags/$tag"
```

Use `minor` or `major` in place of `patch` when appropriate. The Rust
writer has its own version and ships as source inside the npm package.

Watch the [Actions run](https://github.com/ggaidelevicius/trace-please/actions/workflows/publish.yml).
The verification job tests an installed tarball. The publish job downloads
that same tarball and publishes it with provenance using npm trusted publishing.
It needs no npm secret. Confirm the release with `npm view trace-please version`.

If authentication fails, check the package's trusted publisher on npm.
It must allow direct publishing from `ggaidelevicius/trace-please` and
`publish.yml`. [npm expires a new connection](https://docs.npmjs.com/trusted-publishers/)
after two days without a successful publication. Recreate an expired connection,
check that the version is still unpublished, then rerun the failed job.
If the artifact has expired, rerun all jobs on the original tag push.

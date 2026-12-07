## Summary

Briefly describe the changes in this pull request and link any related issues (`Closes #...`).

## Type of Change

- [ ] Bug fix (non-breaking change fixing an issue)
- [ ] New feature (non-breaking change adding functionality)
- [ ] Refactor / performance improvement
- [ ] DevOps / CI / packaging / documentation

## Verification

- [ ] `cd web && npm ci && npm run build` passes
- [ ] `go vet ./...` passes
- [ ] `go test -race -cover ./...` passes
- [ ] Zero-CGO build (`CGO_ENABLED=0 go build ./cmd/server ./cmd/agent`) verified

## Notes for Reviewers

Highlight any schema migrations, flag changes, security considerations, or UI screenshots.

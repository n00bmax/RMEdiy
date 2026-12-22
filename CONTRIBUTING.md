Development & Tests

Format and vet the code:

```sh
gofmt -w .
go vet ./...
```

Run unit tests:

```sh
go test ./...
```

Build:

```sh
go build ./...
```

CI suggestions:
- Add GitHub Actions to run `gofmt`, `go vet`, and `go test` on push/PR.
- Add a job to run `golangci-lint` if desired (install in CI).

#!/bin/bash
# A program in Go is formatted, vetted and tested, and builds for the servers, which are arm:
#   go.sh <folder> <package of its main> [more for go test]
# go.mod names the version of Go, and the installed one fetches it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../$1"

# gofmt -d ends with 1 when it finds something, and in some versions with 0.
test -z "$(gofmt -l .)" || {
  gofmt -d . || true
  exit 1
}
go mod verify
go vet ./...
go test -race "${@:3}" ./...
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o /dev/null "$2"

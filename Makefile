# Two variants ship for every platform.
#
#   rmediy               default: no screen capture
#   rmediy-screencapture adds the sync.rgb.source "screen" sampler
#
# The sampler is behind a build tag because Defender's ML model scores a
# binary that captures the screen as an infostealer (Trojan:Win32/Bearfoos.A!ml)
# and quarantines it as it is written. Measured here: stubbing the four
# capture calls is the difference between a build that is accepted and one
# that is not; MIDI, OSC and the HTTP server contribute nothing. So the
# default download is the one that installs without frightening anybody, and
# the sampler is there for whoever wants it. See AGENTS.md.

TAGS_CAPTURE := screencapture
# Audio measurement. It adds code on Windows and macOS only.
TAGS_AUDIO   := audiocapture
DIST         := dist
# .exe on Windows, empty elsewhere - without it the release artifacts
# come out extensionless on Windows and will not run.
EXT          := $(shell go env GOEXE)

.PHONY: run build build-capture build-win build-darwin install test release clean

run:
	go run .

build:
	GO111MODULE=on CGO_ENABLED=1 go build -o rmediy .

build-capture:
	GO111MODULE=on CGO_ENABLED=1 go build -tags $(TAGS_CAPTURE) -o rmediy-screencapture .

build-win:
	GO111MODULE=on GOOS=windows CGO_ENABLED=1 go build -o rmediy.exe .

build-darwin:
	GO111MODULE=on GOOS=darwin GOARCH=amd64 CC=clang CXX=clang go build -o rmediy .

install:
	CGO_ENABLED=1 go install .

# Both tag sets, because a stub that stops compiling is invisible otherwise:
# the default build never references the real capture code and the capture
# build never references the stubs.
test:
	go test -count=1 ./...
	go test -count=1 -tags $(TAGS_CAPTURE) ./...

# Release artifacts for the host platform, both variants, named so the
# difference is obvious on a downloads page.
release: clean
	@mkdir -p $(DIST)
	GO111MODULE=on CGO_ENABLED=1 go build -tags $(TAGS_AUDIO) -o $(DIST)/rmediy$(EXT) .
	GO111MODULE=on CGO_ENABLED=1 go build -tags $(TAGS_CAPTURE),$(TAGS_AUDIO) -o $(DIST)/rmediy-screencapture$(EXT) .
	@cd $(DIST) && sha256sum rmediy$(EXT) rmediy-screencapture$(EXT) > SHA256SUMS
	@echo "built in $(DIST):" && ls -l $(DIST) && echo && cat $(DIST)/SHA256SUMS

clean:
	@rm -rf $(DIST)

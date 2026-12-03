# syntax=docker/dockerfile:1.7
FROM golang:1.27.4-alpine AS build
WORKDIR /src
COPY apps/checker/go.mod apps/checker/go.sum ./
COPY apps/checker/*.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/checker .

# static:nonroot, pinned by digest: the tag moves.
FROM gcr.io/distroless/static:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /out/checker /checker
USER nonroot:nonroot
ENTRYPOINT ["/checker"]

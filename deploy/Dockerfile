# syntax=docker/dockerfile:1

ARG NODE_VERSION=22-alpine
ARG GO_VERSION=1.26-alpine

FROM node:${NODE_VERSION} AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:${GO_VERSION} AS go-builder
ARG VERSION=dev
ARG COMMIT=none
ARG BUILD_DATE=unknown

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . ./
COPY --from=web-builder /src/web/dist ./web/dist

RUN CGO_ENABLED=0 GOOS=linux go build \
    -trimpath \
    -ldflags="-s -w -X beacon/internal/version.Version=${VERSION} -X beacon/internal/version.Commit=${COMMIT} -X beacon/internal/version.BuildDate=${BUILD_DATE}" \
    -o /out/beacon-server \
    ./cmd/server && \
    mkdir -p /out/data

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=go-builder /out/beacon-server /usr/local/bin/beacon-server
COPY --from=go-builder --chown=65532:65532 /out/data /data

USER nonroot:nonroot
WORKDIR /data
EXPOSE 8080
VOLUME ["/data"]

ENTRYPOINT ["/usr/local/bin/beacon-server"]
CMD ["-addr", ":8080", "-data", "/data"]

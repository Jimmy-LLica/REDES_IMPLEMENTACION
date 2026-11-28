FROM golang:1.23-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends git python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone https://github.com/UniCT-ARSLab/LWN-Simulator.git . && git checkout ba1730292c913a6aad7bda13b1e9cbd4136d88e6
COPY patch.py /tmp/patch.py
COPY radio.go /tmp/radio.go
COPY suelo.go /tmp/suelo.go
RUN python3 /tmp/patch.py && cp /tmp/radio.go simulator/components/forwarder/riegoguard.go && cp /tmp/suelo.go simulator/components/device/riegoguard.go
RUN go install github.com/rakyll/statik@v0.1.7 && cd webserver && statik -f -src=public
RUN go build -o /lwn cmd/main.go
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /lwn /app/lwn
COPY config.json suelos.json /app/
CMD ["/app/lwn"]

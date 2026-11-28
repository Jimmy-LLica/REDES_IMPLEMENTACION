// Pasarela RiegoGuard - Cisco Packet Tracer 9.0.1
var endpoint = "http://127.0.0.1:1880/riegoguard/red";
var accessKey = "";
var farms = [
    { id: "tacna-norte", url: "http://10.40.10.10/telemetria", route: "esperando", virtualStatus: 0, postStatus: 0 },
    { id: "tacna-sur", url: "http://10.40.20.10/telemetria", route: "esperando", virtualStatus: 0, postStatus: 0 }
];

var diagClient = null;
var forwardClients = [null, null];
var virtualClients = [null, null];
var lastDiagnostic = 0;
var lastPoll = 0;
var requestTimeout = 6000;
var diagnosticStarted = 0;

function expire(client, started, now) {
    if (!client || now - started < requestTimeout) return false;
    try { if (typeof client.stop === "function") client.stop(); } catch (e) {}
    return true;
}

function responseTime(status, started) {
    return status > 0 ? Math.max(0, new Date().getTime() - started) : null;
}

function postPacket(client, url, packet) {
    if (accessKey) {
        client.postWithHeader(url, JSON.stringify(packet), {
            "Content-Type": "application/json",
            "X-RiegoGuard-Key": accessKey
        });
    } else if (typeof client.post === "function") {
        client.post(url, "data=" + encodeURIComponent(JSON.stringify(packet)));
    } else if (typeof client.postWithHeader === "function") {
        client.postWithHeader(url, packet);
    }
}

function forward(index, farm, packet) {
    if (forwardClients[index]) return;
    try {
        var client = new RealHTTPClient();
        forwardClients[index] = client;
        farm.forwardStarted = new Date().getTime();
        client.onDone = function (status, body) {
            if (forwardClients[index] !== client) return;
            farm.postStatus = Number(status) || 0;
            farm.postMs = responseTime(farm.postStatus, farm.forwardStarted);
            farm.error = farm.postStatus === 200 ? "" : String(body || "Petición sin respuesta").slice(0, 220);
            Serial.println(">>> " + farm.id + " -> Node-RED HTTP " + status + " (sec " + packet.seq + ")");
            forwardClients[index] = null;
        };
        postPacket(client, endpoint, packet);
    } catch (e) {
        forwardClients[index] = null;
    }
}

function pollFarm(index, farm, now) {
    if (virtualClients[index]) return;
    try {
        var client = new HTTPClient();
        virtualClients[index] = client;
        farm.virtualStarted = now;
        client.onDone = function (status, body) {
            if (virtualClients[index] !== client) return;
            virtualClients[index] = null;
            farm.virtualStatus = Number(status) || 0;
            farm.virtualMs = responseTime(farm.virtualStatus, farm.virtualStarted);
            if (farm.virtualStatus !== 200) {
                farm.route = "sin-respuesta";
                return;
            }

            var packet = null;
            if (typeof body === "object" && body !== null) {
                packet = body;
            } else {
                try { packet = JSON.parse(body); } catch (e) {}
            }

            if (packet && typeof packet === "object") {
                packet.farm = farm.id;
                farm.route = "alcanzable";
                forward(index, farm, packet);
            } else {
                farm.route = "respuesta-invalida";
            }
        };
        client.open(farm.url);
    } catch (e) {
        virtualClients[index] = null;
    }
}

function sendDiagnostic(now) {
    if (diagClient) return;
    if (now - lastDiagnostic < 1000) return;
    lastDiagnostic = now;
    try {
        diagClient = new RealHTTPClient();
        diagnosticStarted = now;
        var currentClient = diagClient;
        diagClient.onDone = function (status, body) { if (diagClient === currentClient) diagClient = null; };
        var payload = {
            norte: farms[0].route, sur: farms[1].route,
            virtualNorte: farms[0].virtualStatus || 0, virtualSur: farms[1].virtualStatus || 0,
            postNorte: farms[0].postStatus || 0, postSur: farms[1].postStatus || 0,
            virtualMsNorte: typeof farms[0].virtualMs === "number" ? farms[0].virtualMs : null,
            virtualMsSur: typeof farms[1].virtualMs === "number" ? farms[1].virtualMs : null,
            postMsNorte: typeof farms[0].postMs === "number" ? farms[0].postMs : null,
            postMsSur: typeof farms[1].postMs === "number" ? farms[1].postMs : null,
            errorNorte: farms[0].error || "", errorSur: farms[1].error || ""
        };
        postPacket(diagClient, endpoint + "/diagnostico", payload);
    } catch (e) { diagClient = null; }
}

function setup() {
    Serial.println("=== Pasarela RiegoGuard Lista ===");
    Serial.println("Destino Node-RED: " + endpoint);
}

function loop() {
    var now = new Date().getTime();
    for (var i = 0; i < farms.length; i++) {
        var farm = farms[i];
        if (expire(virtualClients[i], farm.virtualStarted, now)) {
            virtualClients[i] = null; farm.route = "sin-respuesta"; farm.virtualStatus = 0; farm.virtualMs = null;
        }
        if (expire(forwardClients[i], farm.forwardStarted, now)) {
            forwardClients[i] = null; farm.postStatus = 0; farm.postMs = null; farm.error = "Timeout HTTP real (6 s); se reintentará";
        }
    }
    if (expire(diagClient, diagnosticStarted, now)) diagClient = null;
    if (now - lastPoll >= 2000) {
        lastPoll = now;
        for (var j = 0; j < farms.length; j++) pollFarm(j, farms[j], now);
    }
    sendDiagnostic(now);
    delay(250);
}

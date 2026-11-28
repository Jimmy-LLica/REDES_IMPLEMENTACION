// El generador inserta la identidad de la parcela al comienzo de este programa.
var sequence = 0;
var session = "pt-" + profile.farm + "-" + new Date().getTime();
var moisture = [11, 17, 25, 34];
var previous = new Date().getTime();
var active = -1;
// La conducción disponible es distinta de la lectura cero de una válvula cerrada.
var supplyFlow = typeof profile.supplyFlow === "number" ? profile.supplyFlow : (profile.flow > 0 ? profile.flow : 12);
var supplyPressure = typeof profile.supplyPressure === "number" ? profile.supplyPressure : (profile.pressure > 0 ? profile.pressure : 1.8);

function setup() {
    HTTPServer.route("/telemetria", function (url, response) {
        sequence += 1;
        var now = new Date().getTime();
        var elapsed = Math.max(0, Math.min(120, (now - previous) / 1000));
        previous = now;
        var lower = [12, 18, 26, 35], upper = [18, 26, 35, 45];
        var dry = [3600, 3500, 3400, 3300], wet = [900, 1000, 1100, 1200];
        var cc = [18, 26, 35, 45], a = [0.0000004, 0.0000006, 0.0000008, 0.000001];
        var drying = [4.8, 3.8, 3, 2.2], gain = [0.55, 0.43, 0.35, 0.27];
        for (var s = 0; s < 4; s++) moisture[s] = Math.max(0, moisture[s] - drying[s] * elapsed / 1440 + (s === active ? gain[s] * elapsed * supplyFlow / 12 : 0));
        if (active >= 0 && moisture[active] >= upper[active]) active = -1;
        if (supplyFlow < 7 || supplyPressure < 1.2) active = -1;
        else if (active < 0) for (var k = 0; k < 4; k++) if (moisture[k] <= lower[k] && (active < 0 || moisture[k] / lower[k] < moisture[active] / lower[active])) active = k;
        var valve = active + 1;
        var soil = [];
        var raw = [];
        for (var i = 0; i < 16; i++) {
            var sector = Math.floor(i / 4);
            var b = -cc[sector] / (dry[sector] - wet[sector]) - a[sector] * (dry[sector] + wet[sector]);
            var c = -a[sector] * dry[sector] * dry[sector] - b * dry[sector];
            var adc = (-b - Math.sqrt(b * b - 4 * a[sector] * (c - moisture[sector]))) / (2 * a[sector]);
            raw.push(Math.round(Math.max(1, Math.min(4094, adc + Math.sin(sequence + i) * 3))));
        }
        var packet = {
            v: 3, farm: profile.farm, boot: session, seq: sequence,
            sampledAt: now, valve: valve,
            flow: valve ? supplyFlow : 0, pressure: valve ? supplyPressure : 0,
            raw: raw, air: { temperature: profile.temperature, humidity: profile.humidity }
        };
        response.setContentType("application/json");
        response.send(JSON.stringify(packet));
    });
    var started = HTTPServer.start(80);
    Serial.println(profile.farm + (started === false ? " no pudo abrir el puerto HTTP virtual 80" : " disponible en /telemetria"));
    // if (typeof Network !== "undefined") Serial.println("IP virtual " + Network.localIP() + " · puerta " + Network.gatewayIP());
}

function loop() {
    delay(1000);
}

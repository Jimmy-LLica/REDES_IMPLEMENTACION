from pathlib import Path

def replace(file, old, new):
    p = Path(file)
    text = p.read_text()
    if old not in text:
        raise RuntimeError('La versión de LWN cambió; revisar parche: ' + file)
    p.write_text(text.replace(old, new, 1))

replace('simulator/components/forwarder/api.go',
        'for _, up := range f.DevToGw[DevEUI] {\n\t\tup.Push(rxpk)\n\t}',
        'for key, up := range f.DevToGw[DevEUI] {\n\t\tif result, ok := radio(rxpk, f.Devices[DevEUI], f.Gateways[key]); ok { up.Push(result) }\n\t}')
replace('simulator/components/device/uplinks.go',
        '\t\t\tpayload = d.Info.Status.Payload',
        '\t\t\tpayload = d.riegoPayload(d.Info.Status.Payload)')
# RG3 necesita 46 bytes; el ensayo local usa AU915 sin límite dwell de 400 ms.
replace('simulator/components/device/api.go', 'lorawan.DwellTime400ms', 'lorawan.DwellTimeNoLimit')
replace('simulator/components/device/api.go',
        'd.Info.Configuration.Channels = d.Info.Configuration.Region.GetChannels()',
        'd.Info.Configuration.Channels = d.Info.Configuration.Region.GetChannels()\n\tfor i := range d.Info.Configuration.Channels { if i > 7 { d.Info.Configuration.Channels[i].Active = false; d.Info.Configuration.Channels[i].EnableUplink = false } }')
# RX1 AU915 usa los ocho canales descendentes, almacenados tras los 72 ascendentes.
replace('simulator/components/device/regional_parameters/au915_928.go',
        'newIndexChannel := indexChannel % 8', 'newIndexChannel := 72 + indexChannel % 8')
replace('simulator/components/device/regional_parameters/au915_928.go',
        'DataRateRx1 := uint8(0)', 'DataRateRx1 := uint8(8)')
replace('simulator/components/device/regional_parameters/au915_928.go',
        'indexChannel = rand.Int() % au.GetNbReservedChannels()', 'indexChannel = rand.Int() % 8')
# Conserva el canal y DR utilizados en OTAA para calcular correctamente RX1.
replace('simulator/components/device/createRXPK.go',
        'datarate, indexChannelUp = d.Info.Configuration.Region.SetupInfoRequest(int(d.Info.Status.IndexchannelActive))',
        'datarate, indexChannelUp = d.Info.Configuration.Region.SetupInfoRequest(int(d.Info.Status.IndexchannelActive))\n\t\td.Info.Status.IndexchannelActive = uint16(indexChannelUp)\n\t\td.Info.Status.DataRate = 2')
replace('simulator/components/device/otaa.go',
        'd.Print("Joined", nil, util.PrintBoth)',
        'd.Info.Status.DataRate = d.Info.Configuration.DataRateInitial\n\t\t\td.Print("Joined", nil, util.PrintBoth)')
# Usa tiles HTTPS compatibles con el proxy inverso y centra el mapa inicial en Tacna.
replace('webserver/public/js/custom/custom.js',
        "var osmUrl='http://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';",
        "var osmUrl='https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png';")
replace('webserver/public/js/custom/custom.js',
        "var osmAttrib='&copy; <a href=\"http://osm.org/copyright\">OpenStreetMap</a> contributors'",
        "var osmAttrib='&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors &copy; <a href=\"https://carto.com/attributions\">CARTO</a>'")
replace('webserver/public/js/custom/custom.js',
        "MapHome = new L.Map('map-home').addLayer(osmHome).setView([CoordDefault,CoordDefault], 1);",
        "MapHome = new L.Map('map-home').addLayer(osmHome).setView([-18.0146, -70.2536], 12);")

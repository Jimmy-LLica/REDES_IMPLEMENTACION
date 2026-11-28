"""Genera el .pkt con scripts embebidos para Packet Tracer 9.0.1."""

import argparse
from copy import deepcopy
import json
from pathlib import Path
from xml.etree import ElementTree as ET

from pkt_core import Lab, decode


HERE = Path(__file__).resolve().parent
MASK = "255.255.255.0"
WAN_MASK = "255.255.255.252"


def pointer(element, name, value):
    target = element.find(name)
    if target is None:
        target = ET.SubElement(element, name)
    target.text = str(value)
    return target


def load_device(path, model):
    document = ET.fromstring(decode(path).xml)
    return next(item for item in document.findall("./NETWORK/DEVICES/DEVICE")
                if item.find("ENGINE/TYPE").get("model") == model)


def set_program(device, name, javascript, filesystem_template):
    engine = device.find("ENGINE")
    filesystem = deepcopy(filesystem_template)
    directory = filesystem.find(".//FILE[@class='CFileSystem']/FILES/FILE[@class='CDirectory']")
    pointer(directory, "NAME", name)
    pointer(directory.find(".//FILE_CONTENT[@class='CTextFileContent']"), "TEXT", javascript.rstrip() + "\n")
    original = engine.find("FILE_MANAGER")
    position = list(engine).index(original)
    engine.remove(original)
    engine.insert(position, filesystem)
    applications = pointer(engine, "USER_APPS", "")
    applications.clear()
    pointer(ET.SubElement(applications, "RUNNING_APPS"), "USER_APP", name)
    ET.SubElement(applications, "DESKTOP_APPS")


def save_ios(engine, lines):
    for tag in ("RUNNINGCONFIG", "STARTUPCONFIG"):
        config = engine.find(tag)
        if config is None:
            config = ET.SubElement(engine, tag)
        config.clear()
        for line in lines:
            ET.SubElement(config, "LINE").text = line


def add_switch(lab, name, x, y):
    switch = lab.add_device("2960-24TT", name, x, y)
    save_ios(lab.devs.findall("DEVICE")[-1].find("ENGINE"), [
        "!", "version 15.0", f"hostname {name}", "spanning-tree mode pvst", "!",
        "interface FastEthernet0/1", " switchport mode access", " spanning-tree portfast", "!",
        "interface FastEthernet0/2", " switchport mode access", " spanning-tree portfast", "!",
        "interface GigabitEthernet0/1", " switchport mode access", "!", "end",
    ])
    return switch


def add_router(lab, name, position, router_id, interfaces, passive):
    router = lab.add_device("2911", name, *position)
    engine = lab.devs.findall("DEVICE")[-1].find("ENGINE")
    ports = [port for port in engine.findall(".//PORT")
             if port.findtext("TYPE") == "eCopperGigabitEthernet"]
    config = ["!", "version 15.1", f"hostname {name}", "!", "ip routing", "ip cef", "!"]
    for index, (ip, mask, cost) in enumerate(interfaces):
        config.extend([f"interface GigabitEthernet0/{index}", f" ip address {ip} {mask}",
                       f" ip ospf cost {cost}", " duplex auto", " speed auto", " no shutdown", "!"])
        pointer(ports[index], "POWER", "true")
        pointer(ports[index], "IP", ip)
        pointer(ports[index], "SUBNET", mask)
    config.extend(["router ospf 10", f" router-id {router_id}",
                   f" passive-interface GigabitEthernet0/{passive}"])
    for ip, _, _ in interfaces:
        config.append(f" network {ip} 0.0.0.0 area 0")
    save_ios(engine, config + ["!", "end"])
    return router


def link_routers(lab, left, left_port, right, right_port):
    lab.link(left, left_port, right, right_port)
    pointer(lab.net.findall("./LINKS/LINK/CABLE")[-1], "TYPE", "eCrossOver")


def build(install, output):
    sample_root = install / "saves" / "04 IoT"
    wired = load_device(sample_root / "Solution Examples" / "iot_http.pkt", "SBC-PT")
    example = load_device(sample_root / "Real HTTP" / "real-http-server-js.pkt", "SBC-PT")
    fs = example.find("ENGINE/FILE_MANAGER")
    user_files = fs.findall(".//FILE[@class='CFileSystem']")[1]
    user_files.find("FILES").clear()
    pointer(user_files, "FILE_COUNTER", 0)

    lab = Lab()
    lab.prune_seed_devices()
    lab.models["SBC-PT"] = ET.tostring(wired, encoding="utf-8")
    profiles = [
        ("NORTE", 10, 225, {"farm": "tacna-norte", "temperature": 25, "humidity": 48, "flow": 11, "pressure": 1.6}),
        ("SUR", 20, 525, {"farm": "tacna-sur", "temperature": 21, "humidity": 63, "flow": 9, "pressure": 1.4}),
    ]
    central = add_router(lab, "R-TACNA", (860, 375), "1.1.1.1", [
        ("10.40.100.1", WAN_MASK, 10), ("10.40.100.5", WAN_MASK, 10), ("10.40.30.1", MASK, 1),
    ], passive=2)
    norte = add_router(lab, "R-NORTE", (580, 225), "2.2.2.2", [
        ("10.40.10.1", MASK, 1), ("10.40.100.2", WAN_MASK, 10), ("10.40.100.9", WAN_MASK, 50),
    ], passive=0)
    sur = add_router(lab, "R-SUR", (580, 525), "3.3.3.3", [
        ("10.40.20.1", MASK, 1), ("10.40.100.6", WAN_MASK, 10), ("10.40.100.10", WAN_MASK, 50),
    ], passive=0)
    link_routers(lab, central, "GigabitEthernet0/0", norte, "GigabitEthernet0/1")
    link_routers(lab, central, "GigabitEthernet0/1", sur, "GigabitEthernet0/1")
    link_routers(lab, norte, "GigabitEthernet0/2", sur, "GigabitEthernet0/2")

    for (name, subnet, y, profile), router in zip(profiles, (norte, sur), strict=True):
        gateway = f"10.40.{subnet}.1"
        switch = add_switch(lab, "SW-" + name, 360, y)
        end = lab.add_device("SBC-PT", "PARCELA-" + name, 115, y - 50, pc_ip=[f"10.40.{subnet}.10", MASK, gateway])
        source = "var profile = " + json.dumps(profile) + ";\n" + (HERE / "parcela.js").read_text(encoding="utf-8")
        set_program(lab.devs.findall("DEVICE")[-1], "RiegoGuard " + name + " (JavaScript)", source, fs)
        pc = lab.add_device("PC-PT", "PC-" + name, 115, y + 55, pc_ip=[f"10.40.{subnet}.20", MASK, gateway])
        lab.link(end, "FastEthernet0", switch, "FastEthernet0/1")
        lab.link(pc, "FastEthernet0", switch, "FastEthernet0/2")
        lab.link(switch, "GigabitEthernet0/1", router, "GigabitEthernet0/0")

    switch = add_switch(lab, "SW-CENTRAL", 1050, 375)
    gateway = lab.add_device("SBC-PT", "PASARELA-NODERED", 1225, 315, pc_ip=["10.40.30.10", MASK, "10.40.30.1"])
    set_program(lab.devs.findall("DEVICE")[-1], "RiegoGuard Pasarela (JavaScript)",
                (HERE / "pasarela.js").read_text(encoding="utf-8"), fs)
    pc = lab.add_device("PC-PT", "PC-CENTRAL", 1225, 440, pc_ip=["10.40.30.20", MASK, "10.40.30.1"])
    lab.link(central, "GigabitEthernet0/2", switch, "GigabitEthernet0/1")
    lab.link(switch, "FastEthernet0/1", gateway, "FastEthernet0")
    lab.link(switch, "FastEthernet0/2", pc, "FastEthernet0")
    device_handles = {item.findtext("ENGINE/SAVE_REF_ID"): 10000 + i * 100
                      for i, item in enumerate(lab.devs.findall("DEVICE"))}
    for i, cable in enumerate(lab.net.findall("LINKS/LINK/CABLE")):
        for j, endpoint in enumerate(("FROM", "TO")):
            pointer(cable, endpoint + "_DEVICE_MEM_ADDR", device_handles[cable.findtext(endpoint)])
            pointer(cable, endpoint + "_PORT_MEM_ADDR", 20000 + i * 20 + j)
    pointer(lab.base, "DESCRIPTION", "RiegoGuard Tacna. OSPF area 0 en tres routers con respaldo Norte-Sur. "
            "Para conmutar Norte, corta R-TACNA Gi0/0. Para aislar Norte, corta R-NORTE Gi0/0. "
            "Las estaciones HTTP conservan sus LAN originales. La pasarela reenvía a Node-RED.")
    lab.save(output)
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--packet-tracer", type=Path, required=True, help="Directorio de instalación de Packet Tracer")
    parser.add_argument("--output", type=Path, default=HERE / "RiegoGuard-Red.pkt")
    args = parser.parse_args()
    build(args.packet_tracer, args.output)

"""Actualiza scripts embebidos conservando la topología y los perfiles del .pkt actual.
Requiere pkt_core (el entorno work/pkt-tools ya lo incluye en este equipo).
"""
import argparse
import json
import os
from pathlib import Path
import re
from xml.etree import ElementTree as ET
from pkt_core import decode, encode

def update(source: Path, output: Path, endpoint=None, key=None):
    here = Path(__file__).resolve().parent
    gateway = (here / 'pasarela.js').read_text(encoding='utf-8')
    if endpoint:
        if not endpoint.startswith('https://') or not key:
            raise ValueError('La pasarela remota requiere HTTPS y una clave de telemetría')
        gateway = gateway.replace('var endpoint = "http://127.0.0.1:1880/riegoguard/red";',
                                  'var endpoint = ' + json.dumps(endpoint) + ';')
        gateway = gateway.replace('var accessKey = "";', 'var accessKey = ' + json.dumps(key) + ';')
    original = decode(source)
    root = ET.fromstring(original.xml)
    changed = set()
    for engine in root.findall('./NETWORK/DEVICES/DEVICE/ENGINE'):
        name = engine.findtext('NAME', '')
        for text in engine.findall('.//FILE_CONTENT/TEXT'):
            value = text.text or ''
            if name == 'PASARELA-NODERED' and 'RealHTTPClient' in value and 'var endpoint' in value:
                text.text = gateway
                changed.add(name)
            elif name.startswith('PARCELA-') and 'profile' in value and 'HTTPServer.route' in value:
                match = re.search(r'var\s+profile\s*=\s*(\{[^;]+\})\s*;', value)
                if not match:
                    raise ValueError('No se encontró el perfil de ' + name)
                text.text = match.group(0) + '\n' + (here / 'parcela.js').read_text(encoding='utf-8')
                changed.add(name)
    if changed != {'PASARELA-NODERED', 'PARCELA-NORTE', 'PARCELA-SUR'}:
        raise ValueError('No se encontraron los tres programas: ' + str(changed))
    # pkt_core conserva el formato del contenedor al codificar.
    encode(output, ET.tostring(root, encoding='utf-8'), fmt=original.format_name)
    verify = ET.fromstring(decode(output).xml)
    assert len(verify.findall('./NETWORK/DEVICES/DEVICE')) == len(root.findall('./NETWORK/DEVICES/DEVICE'))
    print('Actualizados tres programas embebidos; topología conservada: ' + str(output))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--origen', type=Path, required=True)
    parser.add_argument('--destino', type=Path, required=True)
    args = parser.parse_args()
    if args.origen.resolve() == args.destino.resolve():
        parser.error('Usa una salida distinta y conserva una copia del original')
    update(args.origen, args.destino, os.getenv('RG_PACKET_TRACER_ENDPOINT'), os.getenv('RG_PACKET_TRACER_KEY'))

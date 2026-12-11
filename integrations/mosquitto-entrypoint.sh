#!/bin/sh
set -eu
mkdir -p /tmp/mosquitto
cp /mosquitto/config/passwd.src /tmp/mosquitto/passwd
cp /mosquitto/config/acl.src /tmp/mosquitto/acl
chown 1883:1883 /tmp/mosquitto/passwd /tmp/mosquitto/acl
chmod 600 /tmp/mosquitto/passwd /tmp/mosquitto/acl
exec /docker-entrypoint.sh /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf

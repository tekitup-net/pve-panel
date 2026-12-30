"""Runs on gateway-fr-mlh1: reads what GET /api/gateway/sites and /ports answer and writes what nginx may follow,
leaving out every line that is not a server of a student.

gateway-lists.py sites DOMAIN PREFIX < "name address" lines         > "name address;" lines, for a map
gateway-lists.py ports FIRST LAST PREFIX < "port address target [udp|both]"  > one server block of nginx for each TCP port
gateway-lists.py udp FIRST LAST PREFIX   < the same lines                     > "port address target" for each UDP port
"""
import ipaddress
import re
import sys

kind, *rest = sys.argv[1:]
prefix = ipaddress.ip_network(rest[-1])
if kind == "sites":
    name = re.compile(r"[a-z0-9][a-z0-9-]{1,28}[a-z0-9]\." + re.escape(rest[0]))
else:
    first, last, seen = int(rest[0]), int(rest[1]), set()

for line in sys.stdin:
    if not line.strip():
        continue  # no port at all is one empty line, not a wrong one
    try:
        words = line.split()
        address = ipaddress.ip_address(words[1])
        # Only to the servers of the students: a wrong line must not open a way to our own machines.
        # Nor to the router of their network, its first address. And no zone ("%eth0"): nginx would not start with it.
        if address not in prefix or address == prefix[1] or getattr(address, "scope_id", None):
            raise ValueError
        if kind == "sites":
            host, _ = words
            if not name.fullmatch(host):
                raise ValueError
            print(f"{host} {address};")
        else:
            # Three words are TCP: what the panel said before it knew UDP.
            port, _, target, proto = words if len(words) == 4 else (*words, "tcp")
            port, target = int(port), int(target)
            # nginx refuses to start with the same port twice.
            if not (first <= port <= last and 0 < target < 65536) or port in seen or proto not in ("tcp", "udp", "both"):
                raise ValueError
            seen.add(port)
            if kind == "ports" and proto != "udp":
                print(f"server {{ listen {port}; listen [::]:{port}; proxy_pass [{address}]:{target}; }}")
            if kind == "udp" and proto != "tcp":
                print(f"{port} {address} {target}")
    except (ValueError, IndexError):
        print(f"line left out: {line.strip()[:100]!r}", file=sys.stderr)

"""What provision-fr-mlh1 may ask over SSH, and nothing else: who waits for a VM, a new system, a new size or a
deletion, with which SSH keys, which VMs may talk to each other, to wait for the next one who asks, and to say
that it is done.

Each order is one function below. Its words are those of the function: as many, and a number where it takes an int.

What each column means is written in one place: "how a request travels", in src/db.ts.

It runs on the machine of the panel, as the only command that the key of provision-fr-mlh1 may run there.
"""

import hashlib
import inspect
import ipaddress
import json
import os
import sqlite3
import sys
import time

# Another database only for the tests: over SSH the whole command is forced, so nobody chooses this word.
PATH = sys.argv[1] if len(sys.argv) > 1 else "/var/lib/pve-panel/panel.db"
database = sqlite3.connect(f"file:{PATH}?mode=rw", uri=True, timeout=20, isolation_level=None)
# An admin who is also in the list of members has servers like the others. An admin who is not is never offered one.
MEMBER = "EXISTS (SELECT 1 FROM students WHERE students.email = lower(users.email))"
WAITING = f"(NOT is_admin OR {MEMBER}) AND NOT deleting AND (SELECT COUNT(*) FROM vms WHERE user_id = users.id) < max_servers"
NOW = "CAST(strftime('%s', 'now') AS INTEGER)"
USERS = f"SELECT email, os FROM users WHERE {WAITING} ORDER BY id"
REINSTALLS = "SELECT email, reinstall, vmid FROM vms JOIN users ON users.id = user_id WHERE reinstall IS NOT NULL"
# What the owners ask for the VMs that exist: "email vmid delete", "email vmid cores MB GB", or "email vmid rescue on"
# (and "off"): start it on the rescue system, or on its own disk again.
# "email vmid delete account": an admin deletes the whole account, also of somebody who is not in the list of members.
CHANGES = "SELECT email, vmid, CASE WHEN remove AND deleting THEN 'delete account' WHEN remove THEN 'delete' ELSE resize END FROM vms JOIN users ON users.id = user_id WHERE remove OR resize != 'full' UNION ALL SELECT email, vmid, CASE rescue WHEN 'asked' THEN 'rescue on' ELSE 'rescue off' END FROM vms JOIN users ON users.id = user_id WHERE rescue IN ('asked', 'leaving') AND NOT remove AND reinstall IS NULL ORDER BY 2, 3"
# The pairs that both owners want, and 1 once the firewall lets them through.
LINKS = "SELECT asker, other, open FROM vm_links WHERE accepted ORDER BY asker, other"
# The VMs that an admin suspended: provision-fr-mlh1 stops them and gives them the tag "seizure".
SUSPENDED = "SELECT vmid FROM vms WHERE suspended ORDER BY vmid"
# The CI runners to make and to delete, "id email asked" or "id email deleting": see src/runners.
RUNNERS = "SELECT runners.id, email, state FROM runners JOIN users ON users.id = user_id WHERE state IN ('asked', 'deleting') ORDER BY runners.id"
# The list of members that the admins keep in the panel: provision-fr-mlh1 makes servers for these people only.
STUDENTS = "SELECT email FROM students ORDER BY email"
# Whose a server or a runner was stays in the audit log, with the address of the person and not their number:
# an abuse report comes after months, the account may be gone by then, and the address of a runner goes to the next one.
SERVER_LINE = "INSERT INTO audit_log (vmid, action, detail) SELECT vmid, 'server_deleted', json_object('email', email) FROM vms LEFT JOIN users ON users.id = user_id WHERE vmid = ? AND remove"
RUNNER_LINE = "INSERT INTO audit_log (vmid, action, detail) SELECT vmid, ?, json_object('email', email, 'address', address) FROM runners JOIN users ON users.id = user_id WHERE runners.id = ? AND state = ? AND address IS NOT NULL"

ORDERS = {}


def order(name):
    def register(work):
        ORDERS[name] = work
        return work

    return register


def show(query, *values):
    for row in database.execute(query, values):
        print(*row)


def shows(query):
    # Not a default argument: a word of the order would take its place, and be run as SQL.
    return lambda: show(query)


# ---- What is asked: the lists that provision-fr-mlh1 reads at each round

ORDERS.update(changes=shows(CHANGES), students=shows(STUDENTS), runners=shows(RUNNERS), suspended=shows(SUSPENDED), links=shows(LINKS))


@order("list")
def waiting():
    # Fails until the panel has started once with the quotas: before that, "os" can be the system of a VM that exists.
    database.execute("SELECT resize FROM vms LIMIT 1")
    # The system: "-" before the offer, "?" before the choice, "!" once told that they are not in the list.
    for email, system in database.execute(USERS):
        print(email, "-" if system is None else "?" if system in ("", "full") else "!" if system == "refused" else system)
    show(REINSTALLS)


@order("wait")
def wait(known: str = ""):
    # Answers when the state is no longer the one given, after 25 s at most.
    end = time.monotonic() + 25
    while True:
        rows = [database.execute(query).fetchall() for query in (USERS, REINSTALLS, CHANGES, LINKS, SUSPENDED, STUDENTS, RUNNERS)]
        state = hashlib.sha256(repr(rows).encode()).hexdigest()
        if known != state or time.monotonic() > end:
            break
        time.sleep(0.5)
    print(state)


# ---- Somebody who waits for a server


@order("offer")
def offer(email: str):
    database.execute(f"UPDATE users SET os = '' WHERE email = ? AND (os IS NULL OR os = 'refused') AND {WAITING}", (email,))


@order("refuse")
def refuse(email: str):
    # Not in the list of students: the panel tells them, where it would let them wait for a server.
    database.execute(f"UPDATE users SET os = 'refused' WHERE email = ? AND {WAITING}", (email,))


@order("keys")
def keys(email: str):
    show("SELECT ssh_keys FROM users WHERE email = ? AND ssh_keys != ''", email)


@order("size")
def size(email: str):
    # "cores MB GB", what they chose for their next VM.
    show("SELECT vm_size FROM users WHERE email = ? AND vm_size IS NOT NULL", email)


@order("servers")
def servers(email: str):
    show("SELECT vmid FROM vms JOIN users ON users.id = user_id WHERE email = ?", email)


@order("full")
def full(who: str):
    # No room for the new VM of this person, or for the new size of this VM.
    if who.isdecimal():
        database.execute("UPDATE vms SET resize = 'full' WHERE vmid = ? AND resize IS NOT NULL", (int(who),))
    else:
        database.execute(f"UPDATE users SET os = 'full' WHERE email = ? AND os IS NOT NULL AND {WAITING}", (who,))


@order("assign")
def assign(vmid: int, email: str):
    # Only a VM that nobody has, only to a student who may have one more.
    done = database.execute(
        f"INSERT OR IGNORE INTO vms (vmid, user_id) SELECT ?, id FROM users WHERE email = ? AND {WAITING}", (vmid, email)
    ).rowcount
    if not done:
        sys.exit("refused: the VM is taken, or the student is unknown or has enough")
    # A new system, unlike a VM that existed before: the panel waits for the end of cloud-init.
    database.execute(f"UPDATE vms SET setup = {NOW} WHERE vmid = ? AND EXISTS (SELECT 1 FROM users WHERE id = user_id AND os != '')", (vmid,))
    # The VMs of one person may talk to each other, until they disconnect them in the panel.
    database.execute(
        "INSERT OR IGNORE INTO vm_links (asker, other, accepted) SELECT ?1, vmid, 1 FROM vms"
        " WHERE vmid != ?1 AND user_id = (SELECT user_id FROM vms WHERE vmid = ?1)", (vmid,)
    )
    # This system is not for the next one.
    database.execute("UPDATE users SET os = NULL WHERE email = ?", (email,))
    detail = json.dumps({"email": email})
    database.execute("INSERT INTO audit_log (vmid, action, detail) VALUES (?, 'vm_creator_assign', ?)", (vmid, detail))


# ---- A server that exists


@order("reinstalled")
def reinstalled(vmid: int):
    # A new VM starts on its own disk.
    database.execute(f"UPDATE vms SET reinstall = NULL, rescue = NULL, ostype = NULL, setup = {NOW} WHERE vmid = ?", (vmid,))
    # Its firewall is new too.
    database.execute("UPDATE vm_links SET open = 0 WHERE ? IN (asker, other)", (vmid,))


@order("resized")
def resized(vmid: int):
    database.execute("UPDATE vms SET resize = NULL WHERE vmid = ?", (vmid,))


@order("rescued")
def rescued(vmid: int, state: str):
    # Only what is still asked: the owner may have changed their mind while the VM restarted.
    if state == "on":
        database.execute("UPDATE vms SET rescue = 'on' WHERE vmid = ? AND rescue = 'asked'", (vmid,))
    elif state == "off":
        database.execute("UPDATE vms SET rescue = NULL WHERE vmid = ? AND rescue = 'leaving'", (vmid,))
    else:
        sys.exit("refused: the state is on or off")


@order("deleted")
def deleted(vmid: int):
    database.execute("PRAGMA foreign_keys = ON")  # with it go the people it is shared with, and its links
    database.execute(SERVER_LINE, (vmid,))
    database.execute("DELETE FROM vms WHERE vmid = ? AND remove", (vmid,))


@order("linked")
def linked(asker: int, other: int):
    database.execute("UPDATE vm_links SET open = 1 WHERE accepted AND asker = ? AND other = ?", (asker, other))


# ---- The CI runners


@order("runner-made")
def runner_made(number: int, vmid: int, address: str):
    # The VM exists and starts. Its address as the panel writes the one of who asks: it gives the token to this address only.
    address = ipaddress.ip_address(address).compressed
    # Not one that was deleted meanwhile: the next round deletes its VM.
    made = database.execute(
        "UPDATE runners SET vmid = ?, address = ?, state = 'starting', created_at = CURRENT_TIMESTAMP WHERE id = ? AND state = 'asked'",
        (vmid, address, number),
    )
    if made.rowcount:
        database.execute(RUNNER_LINE, ("runner_made", number, "starting"))


@order("runner-failed")
def runner_failed(number: int, why: str, *more: str):
    # No VM was made, and the person reads why.
    database.execute("UPDATE runners SET state = 'failed', error = ?, token = NULL WHERE id = ? AND state = 'asked'", (" ".join([why, *more]), number))


@order("runner-deleted")
def runner_deleted(number: int):
    database.execute(RUNNER_LINE, ("runner_deleted", number, "deleting"))
    database.execute("DELETE FROM runners WHERE id = ? AND state = 'deleting'", (number,))


# ---- The order that was given


def arguments(work, words):
    """The words of an order as its function takes them. TypeError: not as many, or a word that is not a number."""
    signature = inspect.signature(work)
    signature.bind(*words)
    kinds = [parameter.annotation for parameter in signature.parameters.values()]
    kinds += kinds[-1:] * len(words)  # the last one takes all the words that are left
    if any(kind is int and not word.isdecimal() for kind, word in zip(kinds, words)):
        raise TypeError("not a number")
    return [kind(word) for kind, word in zip(kinds, words)]


words = os.environ.get("SSH_ORIGINAL_COMMAND", "").split()
try:
    work = ORDERS[words[0]]
    given = arguments(work, words[1:])
except (LookupError, TypeError):
    orders = (" ".join([name, *map(str.upper, inspect.signature(known).parameters)]) for name, known in sorted(ORDERS.items()))
    sys.exit(f"refused: {', '.join(orders)}")
work(*given)

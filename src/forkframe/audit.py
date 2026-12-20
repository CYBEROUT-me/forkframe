"""Audit events from the core. The community edition keeps no log: record() does nothing
until an edition with an audit log sets sink."""

sink = None


def record(actor, action, target='', ip='', **detail):
    """Note who did what. actor is an email, key:<name> or anonymous."""
    if sink is not None:
        sink(actor, action, target, ip, detail)

// SPDX-License-Identifier: GPL-3.0-or-later
// The fields of an MT5 login (the MT5 page and the admin dashboard): the broker
// from the list with its own MT5 and servers (lib/mt5brokers.ts), or another one.
import { useState } from "react";
import { brokerById, brokerOfLink, brokerOfServer } from "@/lib/mt5brokers";
import type { Mt5Account } from "@/lib/mt5host";

export const OTHER = "other"; // a broker, or a server, that is not in the list

export function useMt5Login(a: Pick<Mt5Account, "login" | "server" | "installer">) {
  const [f, setF] = useState({ login: a.login, server: a.server, password: "", installer: a.installer });
  const [broker, setBroker] = useState(() => !a.login ? "" : ((brokerOfServer(a.server) ?? brokerOfLink(a.installer))?.id ?? OTHER));
  const known = brokerById(broker);
  const [typed, setTyped] = useState(!!known && !known.servers.includes(a.server)); // a server that is not in the list
  const same = !!a.login && f.login.trim() === a.login && f.server.trim() === a.server;
  return {
    f, broker, known, typed, same,
    set: (name: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [name]: e.target.value }),
    // Another broker: what belongs to the one before goes.
    pickBroker: (id: string) => {
      const b = brokerById(id);
      setBroker(id);
      setTyped(false);
      setF({ ...f, server: b ? (b.servers.includes(f.server) ? f.server : "") : (known ? "" : f.server), installer: b?.link ?? (known ? "" : f.installer) });
    },
    pickServer: (name: string) => {
      setTyped(name === OTHER);
      setF({ ...f, server: name === OTHER ? "" : name });
    },
    ready: !!broker && !!f.login.trim() && !!f.server.trim() && (same || !!f.password),
    given: { ...f, installer: known?.link ?? f.installer },
  };
}

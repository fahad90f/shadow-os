// SPDX-License-Identifier: GPL-3.0-or-later
// The line that runs across every page, right under the navigation (on the
// sign-in pages, which have none, at the top). It stands still for whoever
// asked the system for less motion.
const TEXT = "This is for educational purposes only. We are not responsible for any type of loss.";
const COPIES = 12; // half of them fill the widest screen: the other half follows them in without a gap

export function Disclaimer() {
  return (
    <div className="disclaimer" role="note">
      <p>{TEXT}</p>
      <div className="disclaimer-track" aria-hidden>
        {Array.from({ length: COPIES }, (_, i) => <span key={i}>{TEXT}</span>)}
      </div>
    </div>
  );
}

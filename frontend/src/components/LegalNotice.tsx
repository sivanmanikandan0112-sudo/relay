import { Link } from "react-router-dom";

// Small "By doing X, you agree to..." line shown on every screen where an
// account is used or created (Login, Join, AcceptInvite). Those screens
// don't render the shared Footer (they're centered single-card layouts),
// so this is how the Terms and Data & privacy pages stay reachable from
// them -- something a school district reviewer checks for.
export function LegalNotice({ action }: { action: string }) {
  const linkStyle = { color: "var(--text-dim-2)", textDecoration: "underline" } as const;
  return (
    <p style={{ fontSize: 11.5, color: "var(--text-faint)", textAlign: "center", lineHeight: 1.5, margin: 0 }}>
      By {action}, you agree to Relay's{" "}
      <Link to="/terms" style={linkStyle}>
        Terms of Service
      </Link>{" "}
      and{" "}
      <Link to="/data-policy" style={linkStyle}>
        Data &amp; privacy
      </Link>{" "}
      policy.
    </p>
  );
}

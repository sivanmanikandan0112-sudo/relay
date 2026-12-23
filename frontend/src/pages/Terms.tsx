import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { Footer, SUPPORT_EMAIL } from "../components/Footer";

// Public, unauthenticated -- the companion to DataPolicy.tsx. Linked from
// the footer on every page, from Login/Join/AcceptInvite at the point an
// account is used or created, and listed in robots.txt/sitemap.xml so a
// school district reviewer can find it at a stable URL.
//
// Kept deliberately consistent with what the app actually does today
// (see README "Data export and account deletion"). If behavior changes
// -- e.g. a true hard-delete path, a new integration, a new service
// provider -- update this page and DataPolicy.tsx in the same change,
// and bump EFFECTIVE_DATE. Not a substitute for review by counsel.
const EFFECTIVE_DATE = "December 22, 2026";
const OPERATOR_NAME = "Sivan Manikandan";

const body = { fontSize: 13.5, color: "var(--text-dim)", lineHeight: 1.65 } as const;
const list = { ...body, lineHeight: 1.7, paddingLeft: 18 } as const;
const linkStyle = { color: "var(--text-dim-2)" } as const;

export function Terms() {
  const { user } = useAuth();

  useEffect(() => {
    document.title = "Terms of Service — Relay";
  }, []);

  return (
    <div className="login-screen" style={{ alignItems: "flex-start", padding: "56px 24px" }}>
      <div style={{ width: "100%", maxWidth: 760, margin: "0 auto" }}>
        <Link
          to={user ? (user.role === "COACH" ? "/brief" : "/checkin") : "/"}
          style={{ color: "var(--text-faint)", fontSize: 13 }}
        >
          ← Back to Relay
        </Link>

        <div className="eyebrow-mono" style={{ marginTop: 18 }}>
          TERMS OF SERVICE
        </div>
        <h1 className="page-title" style={{ margin: "8px 0 6px" }}>
          The rules for using Relay
        </h1>
        <p className="page-subtitle" style={{ maxWidth: "60ch" }}>
          Effective {EFFECTIVE_DATE}. These terms cover your use of Relay at relaycoach.app. How we
          handle your data is described on the{" "}
          <Link to="/data-policy" style={linkStyle}>
            Data &amp; privacy
          </Link>{" "}
          page, which is part of these terms.
        </p>

        <div className="panel" style={{ marginTop: 20 }}>
          <h2>What Relay is</h2>
          <p style={body}>
            Relay is a web-based training-load tool for high school track and cross country teams.
            Athletes log a short daily check-in and their runs; Relay turns that into a readiness
            score that helps a coach decide who to check in with. Relay is operated by{" "}
            {OPERATOR_NAME} ("we", "us"). It runs in a web browser and can be added to a phone's
            home screen; there is no app store download.
          </p>
        </div>

        <div className="panel">
          <h2>Relay is not medical advice</h2>
          <p style={body}>
            Readiness scores, statuses like "Ease back" or "Back off", and every other number in
            Relay are estimates calculated from what athletes report. They can be wrong, and they
            are not a diagnosis, a medical assessment, or a substitute for a coach's judgment, an
            athletic trainer, or a doctor. A "Fresh" status does not mean an athlete is safe to
            train, and a flagged status does not mean they are injured. Decisions about training,
            rest, and injury care remain the responsibility of the athlete, their family, their
            coach, and qualified medical professionals. If you think you are hurt, stop and tell an
            adult or get medical help.
          </p>
        </div>

        <div className="panel">
          <h2>Who can use Relay</h2>
          <ul style={list}>
            <li>
              Relay is for high school coaches and the athletes they coach. You must be at least 13
              years old to have an account.
            </li>
            <li>
              Athlete accounts are only created through a coach's invite or a coach approving a
              request made with a school join code. Coach accounts are only created by a Relay
              administrator or by invitation from another coach. There is no open sign-up.
            </li>
            <li>
              If you are under 18, you should use Relay with the knowledge of a parent or guardian
              and in line with your school's or team's own permission process. Relay does not
              collect parental consent itself.
            </li>
          </ul>
        </div>

        <div className="panel">
          <h2>Your account</h2>
          <ul style={list}>
            <li>Use your real name and an email address you can access. One account per person.</li>
            <li>
              Keep your password private and don't share your login. You're responsible for what
              happens under your account. You can turn on two-factor authentication in My Profile.
            </li>
            <li>
              Tell us right away at{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} style={linkStyle}>
                {SUPPORT_EMAIL}
              </a>{" "}
              if you think someone else has accessed your account.
            </li>
          </ul>
        </div>

        <div className="panel">
          <h2>Coaches and schools</h2>
          <ul style={list}>
            <li>
              Coaches should only invite or approve athletes they actually coach, and only create or
              join a school they actually coach at.
            </li>
            <li>
              Coaches at the same school share visibility of that school's roster. Inviting another
              coach into your school gives them access to every athlete on it.
            </li>
            <li>
              Coaches are responsible for following their school's and district's rules about
              student information, including any consent their school requires before students use
              an online tool. Notes and injury descriptions should stay factual and relevant to
              training.
            </li>
            <li>
              If a school or district signs a separate data privacy agreement with us, that agreement
              controls wherever it conflicts with these terms or the Data &amp; privacy page.
            </li>
          </ul>
        </div>

        <div className="panel">
          <h2>Acceptable use</h2>
          <p style={{ ...body, marginBottom: 8 }}>When using Relay, don't:</p>
          <ul style={list}>
            <li>access, or try to access, another person's account or data you aren't allowed to see;</li>
            <li>enter information about someone else in their name, or impersonate anyone;</li>
            <li>post harassing, threatening, or inappropriate content in notes or check-ins;</li>
            <li>
              try to break, overload, scrape, or get around the security of the service, or use
              automated tools against it; or
            </li>
            <li>use Relay for anything illegal or outside its purpose of supporting team training.</li>
          </ul>
          <p style={{ ...body, marginTop: 10 }}>
            If you find a security problem, please email us instead of testing it further. We'll
            take it seriously.
          </p>
        </div>

        <div className="panel">
          <h2>Your data</h2>
          <p style={body}>
            The check-ins, runs, and notes you enter remain yours. You let us store and process them
            only to run Relay for you and your team: showing them to the people described on the{" "}
            <Link to="/data-policy" style={linkStyle}>
              Data &amp; privacy
            </Link>{" "}
            page, computing readiness scores, and keeping the service working. We don't sell your
            data, rent it, share it with advertisers, or use it for advertising. You can download
            your data or delete your account at any time from My Profile; what deleting an account
            does is described on the Data &amp; privacy page.
          </p>
        </div>

        <div className="panel">
          <h2>The service itself</h2>
          <p style={body}>
            The Relay software, design, and name belong to us. You may use Relay for its intended
            purpose, but you may not copy, resell, or rebrand it. We work to keep Relay available and
            accurate, but it's provided "as is" and "as available": it may have bugs, be down for
            maintenance, or change. We may add, change, or remove features. To the fullest extent the
            law allows, we're not liable for indirect or consequential losses arising from use of
            Relay, including training or health decisions made based on its scores. Nothing here
            limits rights you have under law that can't be waived.
          </p>
        </div>

        <div className="panel">
          <h2>Ending your use</h2>
          <p style={body}>
            You can stop using Relay or delete your account at any time. We may suspend or close an
            account that breaks these terms or puts other users or the service at risk, and we'll
            tell you why when we reasonably can. A coach removing an athlete from a roster does not
            delete the athlete's account.
          </p>
        </div>

        <div className="panel">
          <h2>Changes to these terms</h2>
          <p style={body}>
            If we change these terms, we'll update the effective date above, and for significant
            changes we'll tell users in the app or by email before they take effect. Continuing to
            use Relay after a change means you accept the updated terms.
          </p>
        </div>

        <div className="panel">
          <h2>Governing law and contact</h2>
          <p style={body}>
            These terms are governed by the laws of the State of Texas. Questions about these terms,
            your account, or your data:{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} style={linkStyle}>
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </div>
      </div>
      <Footer />
    </div>
  );
}

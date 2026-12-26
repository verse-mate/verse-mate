import { type LucideIcon, RefreshCw, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type FeatureFlag,
  type User,
  useFlags,
  useIsPhone,
  usePins,
  useRecipients,
  useUsers,
} from "./api";
import { Switch } from "./confirm";
import { dayOf, when } from "./copy";
import { Moderation } from "./moderation";
import { Account, Frame, Logo, type Section, Sections, to } from "./nav";

function SectionPage({
  section,
  action,
  children,
}: {
  section: Section;
  action?: { label: string; Icon: LucideIcon };
  children: ReactNode;
}) {
  const phone = useIsPhone();
  return (
    <Frame
      section={section}
      action={
        action ? (
          <button type="button" className="adm-icon" aria-label={action.label}>
            <action.Icon size={24} strokeWidth={1.75} aria-hidden />
          </button>
        ) : null
      }
    >
      <main id="main" className={phone ? "adm-phone-page" : "adm-page"}>
        <div className="adm-title">
          <h1 className={phone ? "adm-hidden" : undefined}>{section}</h1>
          {action && !phone ? (
            <button type="button" className="adm-button">
              <action.Icon size={20} strokeWidth={1.75} aria-hidden />
              {action.label}
            </button>
          ) : null}
        </div>
        {children}
      </main>
    </Frame>
  );
}

const nameOf = ({ firstName, lastName }: User) => `${firstName} ${lastName}`;

const AdminAction = ({ user }: { user: User }) => (
  <button
    type="button"
    className="adm-link"
    aria-label={`${user.is_admin ? "Remove" : "Make"} admin: ${nameOf(user)}`}
  >
    {user.is_admin ? "Remove Admin" : "Make Admin"}
  </button>
);

export function UsersList() {
  const phone = useIsPhone();
  const { data = [] } = useUsers();
  return (
    <SectionPage section="Users" action={{ label: "Refresh", Icon: RefreshCw }}>
      {phone ? (
        <ul>
          {data.map((user) => (
            <li key={user.id} className="adm-person">
              <div className="grow">
                <p className="who">{nameOf(user)}</p>
                <p className="adm-label">{user.email}</p>
                <p className="adm-label">
                  {`${user.is_admin ? "Admin" : "Regular"}, created ${dayOf(user.createdAt)}`}
                </p>
              </div>
              <AdminAction user={user} />
            </li>
          ))}
        </ul>
      ) : (
        <table className="adm-table">
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Name</th>
              <th scope="col">Admin Status</th>
              <th scope="col">Created</th>
              <th scope="col">
                <span className="adm-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((user) => (
              <tr key={user.id}>
                <td>{user.email}</td>
                <td>{nameOf(user)}</td>
                <td className={user.is_admin ? "strong" : undefined}>
                  {user.is_admin ? "Admin" : "Regular"}
                </td>
                <td className="number">{dayOf(user.createdAt)}</td>
                <td className="act">
                  <AdminAction user={user} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </SectionPage>
  );
}

function Flag({ flag }: { flag: FeatureFlag }) {
  const { data: pins = [] } = usePins(flag.key);
  const [on, setOn] = useState(flag.enabled);
  const [rollout, setRollout] = useState(String(flag.rollout));
  const [description, setDescription] = useState(flag.description);
  const [email, setEmail] = useState("");
  return (
    <section className="adm-flag" aria-labelledby={flag.key}>
      <h2 id={flag.key}>{flag.key}</h2>
      <p className="adm-label">
        {`Last change by ${flag.updated_by_email}, ${when(flag.updated_at)}`}
      </p>
      <Switch label="On for everyone" on={on} onChange={setOn} />
      <div className="adm-inline">
        <label className="adm-field short">
          <span>Rollout, in %</span>
          <input
            inputMode="numeric"
            value={rollout}
            onChange={(event) => setRollout(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="adm-button"
          disabled={rollout === String(flag.rollout)}
        >
          Save Rollout
        </button>
      </div>
      <div className="adm-inline">
        <label className="adm-field">
          <span>Description</span>
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="adm-button"
          disabled={description === flag.description}
        >
          Save Description
        </button>
      </div>
      <h3>
        Pinned accounts
        <span>{`${flag.pinned_on} on, ${flag.pinned_off} off`}</span>
      </h3>
      {pins.length ? (
        <ul className="adm-pins">
          {pins.map((pin) => (
            <li key={pin.user_id}>
              <div className="grow">
                <p>{pin.email}</p>
                <p className="adm-label">
                  {`${pin.enabled ? "On" : "Off"}, by ${pin.created_by_email}, ${dayOf(pin.created_at)}`}
                </p>
              </div>
              <button
                type="button"
                className="adm-link"
                aria-label={`Unpin ${pin.email}`}
              >
                Unpin
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="adm-label">No accounts pinned.</p>
      )}
      <div className="adm-inline">
        <label className="adm-field">
          <span>Account email</span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <div className="pair">
          <button type="button" className="adm-button" disabled={!email.trim()}>
            Pin On
          </button>
          <button type="button" className="adm-button" disabled={!email.trim()}>
            Pin Off
          </button>
        </div>
      </div>
    </section>
  );
}

export function FlagsList() {
  const { data = [] } = useFlags();
  return (
    <SectionPage section="Feature Flags">
      <div className="adm-narrow">
        {data.map((flag) => (
          <Flag key={flag.key} flag={flag} />
        ))}
      </div>
    </SectionPage>
  );
}

const CONFIRM_WORD = "SEND";

export function Compose({
  written,
}: { written: { title: string; body: string; link: string } }) {
  const { data } = useRecipients();
  const [title, setTitle] = useState(written.title);
  const [body, setBody] = useState(written.body);
  const [link, setLink] = useState(written.link);
  const [word, setWord] = useState(CONFIRM_WORD);
  if (!data) return <SectionPage section="Notifications">{null}</SectionPage>;
  const devices = `${data.count.toLocaleString("en-US")} ${data.count === 1 ? "device" : "devices"}`;
  return (
    <SectionPage section="Notifications">
      <form
        className="adm-narrow adm-form"
        onSubmit={(event) => event.preventDefault()}
      >
        <p className="adm-warning">
          <TriangleAlert size={20} strokeWidth={1.75} aria-hidden />
          <span>
            {`This goes to ${devices} as soon as you send it, and can’t be undone.`}
          </span>
        </p>
        <label className="adm-field">
          <span>Title</span>
          <input
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="adm-field">
          <span>Body</span>
          <textarea
            rows={4}
            maxLength={1000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <label className="adm-field">
          <span>Deep link (optional)</span>
          <input
            value={link}
            aria-describedby="link-hint"
            onChange={(event) => setLink(event.target.value)}
          />
        </label>
        <p id="link-hint" className="adm-label hint">
          Starts with versemate://. Leave it empty to only open the app.
        </p>
        <label className="adm-field">
          <span>{`Type ${CONFIRM_WORD} to confirm that this goes to all ${devices}`}</span>
          <input
            autoCapitalize="characters"
            value={word}
            onChange={(event) => setWord(event.target.value)}
          />
        </label>
        <div className="adm-buttons">
          <button
            type="submit"
            className="adm-button main"
            disabled={
              !title.trim() || !body.trim() || word.trim() !== CONFIRM_WORD
            }
          >
            Send Broadcast
          </button>
        </div>
      </form>
    </SectionPage>
  );
}

export function MenuOpen() {
  const phone = useIsPhone();
  if (!phone) return <Moderation />;
  return (
    <div className="adm adm-menu">
      <header className="adm-phonebar">
        <a
          className="adm-icon"
          href={to("moderation/queue")}
          aria-label="Close the menu"
        >
          <X size={24} strokeWidth={1.75} aria-hidden />
        </a>
        <Logo />
      </header>
      <main id="main">
        <h1 className="adm-hidden">Admin sections</h1>
        <Sections current="Moderation" />
        <Account />
      </main>
    </div>
  );
}

"use client";

import { useQuery } from "@tanstack/react-query";
import {
  type ChangeEvent,
  type FormEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { AdminButton } from "../frame/AdminButton";
import { Field } from "../frame/Field";
import { NotLoaded } from "../frame/Listing";
import { FollowedOutcome, Message, useOutcome } from "../frame/Outcome";
import { SectionPage } from "../frame/SectionPage";
import { nothingHasFocus } from "../frame/focus";
import parts from "../frame/parts.module.css";
import { nameOf } from "../frame/sections";
import { useTryAgain } from "../frame/useTryAgain";
import styles from "./Notifications.module.css";
import { getDeviceCount, sendBroadcast } from "./notificationsAdminApi";

const CONFIRM_WORD = "SEND";
const LINK_START = "versemate://";
const NOTHING_WRITTEN = { title: "", body: "", link: "", word: "" };

const devices = (count: number) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "device" : "devices"}`;

const notSent = (error: unknown) => {
  const { status } = error as { status?: number };
  return status && status < 500
    ? "Nothing was sent. Try again."
    : "This did not finish, and some devices may have it already. Check a phone before you send it again.";
};

export const Notifications = () => {
  const { attempt, ...told } = useOutcome();
  const titleField = useRef<HTMLInputElement>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const [written, setWritten] = useState(NOTHING_WRITTEN);
  const [notLink, setNotLink] = useState(false);
  const [sending, setSending] = useState(false);
  const count = useQuery({
    queryKey: ["admin-notifications-recipient-count"],
    queryFn: getDeviceCount,
  });
  const { trying, tried, tryAgain } = useTryAgain(count.refetch);
  const reached = count.data === undefined ? null : devices(count.data);
  const title = written.title.trim();
  const body = written.body.trim();
  const link = written.link.trim();
  const ready =
    reached !== null &&
    !sending &&
    title !== "" &&
    body !== "" &&
    written.word.trim() === CONFIRM_WORD;

  useEffect(() => {
    if (tried && reached && nothingHasFocus()) titleField.current?.focus();
  }, [tried, reached]);

  const field = (name: keyof typeof written) => ({
    autoComplete: "off",
    readOnly: sending,
    value: written[name],
    onChange: ({
      target,
    }: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setWritten((before) => ({ ...before, [name]: target.value }));
      if (name === "link") setNotLink(false);
    },
  });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    if (link && !link.startsWith(LINK_START)) {
      setNotLink(true);
      linkField.current?.focus();
      return;
    }
    setSending(true);
    const sent = await attempt(
      () => sendBroadcast({ title, body, deepLink: link || undefined }),
      {
        done: ({ data }) => `Sent to ${devices(data.recipientCount)}.`,
        failed: notSent,
      },
    );
    setSending(false);
    if (!sent) return;
    setWritten(NOTHING_WRITTEN);
    count.refetch();
  };

  return (
    <SectionPage title={nameOf("notifications")}>
      <form className={`${parts.narrow} ${styles.form}`} onSubmit={send}>
        <FollowedOutcome {...told} />
        {reached === null && (trying || count.isError) ? (
          <NotLoaded
            what="the number of devices"
            trying={trying}
            onRetry={tryAgain}
          />
        ) : (
          <Message kind="notice">
            {reached === null
              ? "Counting the devices this goes to."
              : `This goes to ${reached} as soon as you send it, and can’t be undone.`}
          </Message>
        )}
        <Field label="Title">
          <input ref={titleField} maxLength={200} {...field("title")} />
        </Field>
        <Field label="Body">
          <textarea rows={4} maxLength={1000} {...field("body")} />
        </Field>
        <Field
          label="Deep link (optional)"
          hint={`Starts with ${LINK_START}. Leave it empty to only open the app.`}
          error={
            notLink
              ? `Start the link with ${LINK_START}, or leave it empty.`
              : null
          }
        >
          <input ref={linkField} {...field("link")} />
        </Field>
        <Field
          label={`Type ${CONFIRM_WORD} to confirm that this goes to all ${reached ?? "devices"}`}
        >
          <input autoCapitalize="characters" {...field("word")} />
        </Field>
        <AdminButton
          type="submit"
          kind="main"
          className={styles.send}
          off={!ready}
        >
          {sending ? "Sending…" : "Send Broadcast"}
        </AdminButton>
      </form>
    </SectionPage>
  );
};

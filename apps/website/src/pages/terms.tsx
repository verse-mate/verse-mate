import type { ReactNode } from "react";
import Link from "next/link";
import Seo from "@/components/Seo";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import PageHero from "@/components/ui/PageHero";
import Section from "@/components/ui/Section";
import Reveal from "@/components/ui/Reveal";

const LAST_UPDATED = "December 26, 2026";

const RULES = [
  "No insults, threats or bullying",
  "No hatred of a person or group",
  "No sexual content",
  "Nothing that encourages violence, self-harm or crime",
  "No profanity",
  "No advertising or spam",
  "No other person’s private details",
];

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4 font-inter text-body text-brand-slate">
      <h2 className="mb-2 border-b-4 border-brand-tan pb-2 font-merriweather text-2xl font-bold text-brand-black">
        {title}
      </h2>
      {children}
    </div>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="list-disc pl-6">{children}</ul>;
}

function Email() {
  return (
    <a href="mailto:info@versemate.org" className="text-brand-gold underline">
      info@versemate.org
    </a>
  );
}

function PrivacyPolicy() {
  return (
    <Link href="/privacy" className="text-brand-gold underline">
      Privacy Policy
    </Link>
  );
}

export default function Terms() {
  return (
    <div className="flex min-h-screen flex-col">
      <Seo
        title="Terms of Service | VerseMate"
        description="The rules for commenting in VerseMate, how comments are checked, and how to report, block and reach our team."
      />
      <Header />

      <main id="main-content" className="flex-1">
        <PageHero title="Terms of Service" image="/give.png" align="center">
          <p className="m-0 text-center font-inter text-body text-white/80">
            Last Updated: {LAST_UPDATED}
          </p>
        </PageHero>

        <Section className="bg-white" containerClassName="max-w-[820px]">
          <Reveal className="flex w-full flex-col gap-12">
            <div className="flex flex-col gap-4 font-inter text-body text-brand-slate">
              <p>
                VerseMate is a Bible reading app and website run by VerseMate, a
                501(c)(3) nonprofit organization. These terms are about using
                it, and above all about the comments you write for other people
                to read. By using VerseMate you agree to them.
              </p>
              <p>
                Our <PrivacyPolicy /> explains what we do with your information.
              </p>
            </div>

            <Part title="Who Can Comment">
              <p>
                Commenting is for people aged 13 and older. Before your first
                comment, we ask you to confirm your age and agree to these
                terms.
              </p>
            </Part>

            <Part title="Community Rules">
              <p>
                When you read a plan with friends, the others in it can read
                your comments and see your name and picture. In all three:
              </p>
              <List>
                {RULES.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </List>
              <p>
                Quoting Scripture is always welcome, and so is talking about its
                hard passages. So are questions, doubts and honest disagreement
                about what a passage means.
              </p>
            </Part>

            <Part title="How Comments Are Checked">
              <p>
                An automated check reads every comment before anyone else sees
                it. We use OpenAI for this check, and it can be wrong, so our
                team looks at every comment it refuses.
              </p>
              <p>
                Our team reads a comment only when the check did not let it
                through, or when someone reported it or the person who wrote it.
                With a reported comment, they also see the ones just before it.
              </p>
            </Part>

            <Part title="What Can Follow">
              <List>
                <li>
                  A comment that breaks the rules can be refused before anyone
                  sees it, or removed later.
                </li>
                <li>
                  A comment that someone reports can be hidden until our team
                  has looked at it.
                </li>
                <li>
                  A name or picture that breaks the rules can be hidden from
                  others.
                </li>
                <li>
                  A person who breaks the rules can be stopped from commenting.
                  The rest of their account keeps working.
                </li>
              </List>
            </Part>

            <Part title="Reporting and Blocking">
              <p>
                You can report a comment, or a person in your plan, and say what
                is wrong. Our team reads every report. We don’t tell anyone who
                reported them.
              </p>
              <p>
                You can also block a person. You stop seeing each other’s
                comments, and you can undo it in Settings.
              </p>
            </Part>

            <Part title="If You Disagree With a Decision">
              <p>
                Write to <Email /> within 90 days of the decision, and someone
                from our team will look at it again. After 90 days we erase the
                copy we would need to do that.
              </p>
            </Part>

            <Part title="If Someone May Be in Danger">
              <p>
                VerseMate is not an emergency service. When a comment sounds
                like its writer may be in danger, we don’t post it, we show them
                where to find help, and someone from our team may write to them
                by email.
              </p>
              <p>
                If you or someone near you is in danger now, call your local
                emergency number. In the US, you can also call or text 988, day
                or night. In other countries,{" "}
                <a
                  href="https://findahelpline.com"
                  className="text-brand-gold underline"
                >
                  findahelpline.com
                </a>{" "}
                shows who you can talk to.
              </p>
            </Part>

            <Part title="Your Comments Are Yours">
              <p>
                What you write stays yours. You let us store it, check it and
                show it to the people in the same plan. You can delete a comment
                at any time, and it disappears for everyone. Our{" "}
                <PrivacyPolicy /> says how long we keep a copy that our team is
                reviewing.
              </p>
            </Part>

            <Part title="Changes to These Terms">
              <p>
                We may update these terms, and the date at the top of this page
                changes when we do. When a change affects what you agreed to, we
                ask you again before your next comment.
              </p>
            </Part>

            <Part title="Contact Us">
              <p>
                Questions about these terms, or about a comment? Write to{" "}
                <Email />.
              </p>
            </Part>
          </Reveal>
        </Section>
      </main>

      <Footer />
    </div>
  );
}

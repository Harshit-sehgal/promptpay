import { Check, Clock3, Hourglass, Sparkle } from 'lucide-react';
import { Reveal } from '@/components/motion/reveal';

const STEPS = [
  { icon: Hourglass, time: '0:00', text: 'You hand your agent a task and wait.' },
  { icon: Sparkle, time: '0:01', text: 'One labelled card appears. Close it any time.' },
  { icon: Check, time: '0:12', text: 'Your agent finishes. The card is gone.' },
];

const AGENT_STEPS = [
  { text: 'Reading files', done: true },
  { text: 'Running tests', done: true },
  { text: 'Writing a fix', done: false },
];

const SENT = ['A wait started', 'Which tool it was', 'The card was shown', 'For how long'];

export function WaitTimeline() {
  return (
    <section id="how-it-works" className="home-section">
      <div className="home-inner">
        <div className="section-head">
          <span className="section-pill">How it works</span>
          <Reveal as="h2">One wait, start to finish.</Reveal>
        </div>

        <ol className="steps">
          {STEPS.map(({ icon: Icon, time, text }) => (
            <li key={time}>
              <Icon aria-hidden="true" />
              <span className="steps__time">{time}</span>
              <p>{text}</p>
            </li>
          ))}
        </ol>

        <Reveal className="showcase">
          <div className="showcase__float showcase__float--left" aria-hidden="true">
            0:01
          </div>
          <div className="showcase__float showcase__float--right" aria-hidden="true">
            <Check strokeWidth={3} />
          </div>
          {/* An illustration of one wait in an editor, not a live product view. */}
          <div
            className="app"
            role="img"
            aria-label="An editor during one wait: the agent's progress, the timer, the sponsored card and what Ateva records."
          >
            <div className="app__side">
              <p className="app__brand">ateva</p>
              <p className="app__label">Session</p>
              <p className="app__item is-active">Current wait</p>
              <p className="app__item">Privacy</p>
              <p className="app__item">Settings</p>
            </div>
            <div className="app__main">
              <p className="app__hello">
                <span>Your agent is</span> working
              </p>
              <div className="app__grid">
                <div className="app__panel app__panel--todo">
                  <p className="app__panel-title">fix the flaky checkout test</p>
                  {AGENT_STEPS.map((step) => (
                    <p key={step.text} className={`app__check${step.done ? ' is-done' : ''}`}>
                      <span>{step.done && <Check strokeWidth={3} />}</span>
                      {step.text}
                    </p>
                  ))}
                </div>
                <div className="app__panel app__panel--timer">
                  <p className="app__panel-title">
                    <Clock3 /> Wait
                  </p>
                  <p className="app__time">0:09</p>
                </div>
                <div className="app__panel app__panel--sent">
                  <p className="app__panel-title">Sent to Ateva</p>
                  <ul>
                    {SENT.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div className="app__panel app__panel--ad">
                  <p className="app__panel-title">Sponsored</p>
                  <div className="app__ad">
                    <strong>Tidewater CI</strong>
                    2,000 free build minutes a month for open-source repos.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

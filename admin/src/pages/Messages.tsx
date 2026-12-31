import {useQuery} from '@tanstack/react-query';
import {lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {q, useFeedbackReply, useFeedbackSeen} from '../api/queries';
import type {FeedbackMessage, FeedbackReply} from '../api/types';
import {PageHeader, Pill, UserLabel} from '../components/Bits';
import {Icon} from '../components/Icon';
import {EmptyState, ErrorState} from '../components/States';
import {splitLinks} from '../feedback/links';
import {shrinkPhoto, toBase64, useMediaUrl, useRecorder} from '../feedback/media';
import {useUrlState} from '../hooks/useUrlState';
import {usePrefs} from '../i18n/prefs';

const FeedbackMap = lazy(() => import('../components/map/FeedbackMap'));

const seconds = (ms: number | null) => {
  const s = Math.round((ms ?? 0) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The users' feedback from the app: the conversations, one conversation with its places, and the reply box. */
export default function Messages() {
  const {t, fmt} = usePrefs();
  const [state, setState] = useUrlState({u: ''});
  const list = useQuery(q.feedback());
  const conversations = list.data?.items ?? [];
  const userId = state.u;

  return (
    <div className="page page-messages">
      <PageHeader title={t('fbTitle')} text={t('fbText')} />
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      <div className="msg-layout">
        <aside className="card msg-list">
          {conversations.length === 0 && !list.isPending ? (
            <EmptyState title={t('fbNone')} text={t('fbNoneText')} />
          ) : (
            <ul>
              {conversations.map(c => (
                <li key={c.userId}>
                  <button
                    type="button"
                    className={`${userId === c.userId ? 'on' : ''}${c.unseen ? ' unseen' : ''}`}
                    onClick={() => setState({u: c.userId})}
                  >
                    <span className="ll-main">
                      <UserLabel phone={c.phone} name={c.name} />
                      <small dir="auto" className="msg-last">
                        {c.lastSender === 'admin' && <Icon name="check" size={13} />}
                        {c.lastKind === 'voice'
                          ? `🎤 ${t('fbVoice')}`
                          : c.lastKind === 'image'
                            ? `📷 ${t('fbPhoto')}`
                            : c.lastText}
                      </small>
                    </span>
                    <span className="ll-side">
                      <small>{fmt.relative(c.lastAt)}</small>
                      {c.unseen > 0 && <span className="nav-badge">{fmt.num(c.unseen)}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        {userId ? <Conversation key={userId} userId={userId} /> : <div className="card msg-empty">{t('fbPick')}</div>}
      </div>
    </div>
  );
}

function Conversation({userId}: {userId: string}) {
  const {t} = usePrefs();
  const conversation = useQuery(q.feedbackConversation(userId));
  const seen = useFeedbackSeen();
  const [focus, setFocus] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const messages = conversation.data?.messages ?? [];
  const lastSeq = messages.at(-1)?.seq ?? 0;

  // Open in the dashboard: the user's messages are seen.
  const unseenUpTo = messages.filter(m => m.sender === 'user' && !m.seenAt).at(-1)?.seq;
  useEffect(() => {
    if (unseenUpTo !== undefined) seen.mutate({userId, upTo: unseenUpTo});
    // seen.mutate is stable enough; run once per new unseen message.
  }, [userId, unseenUpTo]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    scroller.current?.scrollTo({top: scroller.current.scrollHeight});
  }, [lastSeq]);

  if (conversation.error) return <ErrorState error={conversation.error} onRetry={() => conversation.refetch()} />;
  const user = conversation.data?.user;
  const located = messages.some(m => m.lat !== null);

  return (
    <section className="card msg-chat">
      <header className="msg-head">
        {user && <UserLabel phone={user.phone} name={user.name} />}
      </header>
      {located && (
        <div className="msg-map">
          <Suspense fallback={<div className="skeleton map-skeleton" />}>
            <FeedbackMap messages={messages} focus={focus} />
          </Suspense>
        </div>
      )}
      <div className="msg-scroll" ref={scroller}>
        {messages.map(m => (
          <Bubble key={m.id} m={m} focused={focus === m.id} onPlace={() => setFocus(m.id)} />
        ))}
        {!messages.length && !conversation.isPending && <p className="msg-empty-chat">{t('fbNone')}</p>}
      </div>
      <Composer userId={userId} />
    </section>
  );
}

function Bubble({m, focused, onPlace}: {m: FeedbackMessage; focused: boolean; onPlace: () => void}) {
  const {t, fmt} = usePrefs();
  const mine = m.sender === 'admin';
  return (
    <div className={`bubble ${mine ? 'out' : 'in'}${focused ? ' focused' : ''}`}>
      {mine && m.adminName && <small className="bubble-who">{m.adminName}</small>}
      {m.kind === 'voice' && <Voice m={m} />}
      {m.kind === 'image' && <Photo id={m.id} />}
      {m.text && (
        <p dir="auto">
          {splitLinks(m.text).map((piece, i) =>
            'href' in piece ? (
              <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer">
                {piece.text}
              </a>
            ) : (
              <span key={i}>{piece.text}</span>
            ),
          )}
        </p>
      )}
      <div className="bubble-foot">
        {m.lat !== null && m.lon !== null && (
          <button type="button" className="place-chip" onClick={onPlace} title={`${m.lat}, ${m.lon}`}>
            <Icon name="live" size={13} /> {t('fbPlace')}
            {m.accuracy !== null && <bdi dir="ltr"> ±{Math.round(m.accuracy)} m</bdi>}
          </button>
        )}
        <time dateTime={m.createdAt}>{fmt.dateTime(m.createdAt)}</time>
        {mine && (
          <span className={`ticks${m.seenAt ? ' seen' : ''}`} title={m.seenAt ? t('fbSeen') : t('fbDelivered')}>
            {m.seenAt ? '✓✓' : '✓'}
          </span>
        )}
      </div>
    </div>
  );
}

function Voice({m}: {m: FeedbackMessage}) {
  const {t} = usePrefs();
  const {url, failed} = useMediaUrl(m.id);
  if (failed) return <small className="muted">{t('fbMediaFailed')}</small>;
  return (
    <div className="voice">
      {url ? <audio controls preload="metadata" src={url} /> : <div className="skeleton voice-skeleton" />}
      <small>{seconds(m.durationMs)}</small>
    </div>
  );
}

function Photo({id}: {id: string}) {
  const {t} = usePrefs();
  const {url, failed} = useMediaUrl(id);
  const [open, setOpen] = useState(false);
  if (failed) return <small className="muted">{t('fbMediaFailed')}</small>;
  if (!url) return <div className="skeleton photo-skeleton" />;
  return (
    <>
      <button type="button" className="photo" onClick={() => setOpen(true)} aria-label={t('fbPhoto')}>
        <img src={url} alt="" />
      </button>
      {open && (
        <div className="lightbox" role="dialog" onClick={() => setOpen(false)}>
          <img src={url} alt="" />
        </div>
      )}
    </>
  );
}

function Composer({userId}: {userId: string}) {
  const {t} = usePrefs();
  const reply = useFeedbackReply(userId);
  const recorder = useRecorder();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const send = (body: Omit<FeedbackReply, 'id'>) => {
    setError(null);
    reply.mutate({id: crypto.randomUUID(), ...body}, {onError: e => setError(`${t('fbSendFailed')}: ${e.message}`)});
  };

  const sendText = () => {
    const value = text.trim();
    if (!value) return;
    send({kind: 'text', text: value});
    setText('');
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendText();
    }
  };

  const record = () =>
    recorder
      .start(async (blob, durationMs) => send({kind: 'voice', media: await toBase64(blob), durationMs}))
      .catch(() => setError(t('fbMicDenied')));

  const photo = async (file: File | undefined) => {
    if (!file) return;
    try {
      send({kind: 'image', media: await toBase64(await shrinkPhoto(file))});
    } catch (e) {
      setError(`${t('fbSendFailed')}: ${(e as Error).message}`);
    }
  };

  return (
    <footer className="msg-compose">
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {recorder.recording ? (
        <div className="recording">
          <span className="rec-dot" aria-hidden="true" />
          <b>{seconds(recorder.elapsedMs)}</b>
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={() => recorder.stop(true)}>
            {t('fbCancel')}
          </button>
          <button type="button" className="btn primary" onClick={() => recorder.stop()}>
            <Icon name="send" className="flip-rtl" /> {t('fbStopSend')}
          </button>
        </div>
      ) : (
        <div className="compose-row">
          <button type="button" className="icon-btn" onClick={record} title={t('fbRecord')} aria-label={t('fbRecord')}>
            <Icon name="mic" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => fileInput.current?.click()}
            title={t('fbAttach')}
            aria-label={t('fbAttach')}
          >
            <Icon name="image" />
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            onChange={e => {
              void photo(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <textarea
            dir="auto"
            rows={1}
            value={text}
            placeholder={t('fbReplyPlaceholder')}
            onChange={e => setText(e.target.value)}
            onKeyDown={onKey}
          />
          <button
            type="button"
            className="btn primary"
            onClick={sendText}
            disabled={!text.trim() || reply.isPending}
          >
            <Icon name="send" className="flip-rtl" /> {t('fbSend')}
          </button>
        </div>
      )}
      {reply.isPending && <Pill>{t('fbSending')}</Pill>}
    </footer>
  );
}

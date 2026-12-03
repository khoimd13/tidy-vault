import { useEffect, useState } from 'preact/hooks';
import { categoryById } from '../../../shared/categories';
import { formatApproxSize, formatExactSize, measureSpace } from '../../../suggest/space';
import type { SuggestionGroup } from '../../../suggest/suggestions';
import { useI18n, type I18n } from '../../i18n';
import {
  clearBadge,
  getFlag,
  openGooglePhotos,
  savePendingCount,
  setFlag,
} from '../../lib/chromeApi';
import { AiSparkle } from '../components/AiSparkle';
import { Brand } from '../components/Brand';
import { LanguagePicker } from '../components/LanguagePicker';
import { ScanLoader } from '../components/ScanLoader';
import { Thumb } from '../components/Thumb';
import { Tip } from '../components/Tip';
import type { Vault } from '../useVault';

interface Props {
  vault: Vault;
  onReview: (categoryId: string) => void;
  onCleanup: () => void;
}

const REMINDER = 'reminder';

function monthOf(iso: string, locale: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t)
    ? iso
    : new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric' }).format(new Date(t));
}

function span(i18n: I18n, s: { from: string; to: string }): string {
  const from = monthOf(s.from, i18n.locale);
  const to = monthOf(s.to, i18n.locale);
  return from === to ? i18n.t('mostlyOne', { m: from }) : i18n.t('mostly', { from, to });
}

export function Home({ vault, onReview, onCleanup }: Props) {
  const i18n = useI18n();
  const { t, n } = i18n;
  // A photo can be in several groups; count it once.
  const all = vault.groups.flatMap((g) => g.suggestions);
  const total = new Set(all.map((s) => s.item.id)).size;
  // The headline only counts what Vault Tidy actually recommends (High/Medium); Low items such as
  // long videos are often precious, so they don't inflate it. Each card still shows its own size.
  const space = measureSpace(
    all.filter((s) => s.confidence !== 'low'),
    vault.sizes,
  );
  const hasData = vault.itemCount > 0 || vault.counts.clutter > 0 || vault.counts.kept > 0;

  // Keep the reminder badge's count current, and clear the badge now the panel is open.
  useEffect(() => {
    void savePendingCount(total);
  }, [total]);
  useEffect(() => {
    void clearBadge();
  }, []);

  return (
    <main class="screen">
      <Brand />
      <header class="row">
        <h2 tabIndex={-1}>{t('suggestions')}</h2>
        {vault.account?.email && (
          <span class="muted account" title={t('accountTitle')}>
            {vault.account.email}
          </span>
        )}
      </header>

      {hasData && (
        <section class="summary row">
          <div class="stack">
            <strong>{t('toReview', { n: n(total) })}</strong>
            {space.total > 0 && (
              <span class="space" title={spaceNote(i18n, space)}>
                {t('couldFree', { size: formatSpace(i18n, space) })}
              </span>
            )}
            {vault.sizesError && !space.exact && (
              <span class="muted size-note">
                {t('sizesUnavailable', { reason: vault.sizesError })}
              </span>
            )}
            <span class="muted">
              {t('listAndKept', { c: n(vault.counts.clutter), k: n(vault.counts.kept) })}
            </span>
          </div>
          {vault.counts.clutter > 0 && <button onClick={onCleanup}>{t('cleanupList')}</button>}
        </section>
      )}

      <ScanCard vault={vault} i18n={i18n} />
      <AiLine vault={vault} i18n={i18n} />
      {vault.error && (
        <p class="notice" role="alert">
          {vault.error.code === 'notConnected'
            ? `${t('notConnected')} (${vault.error.detail})`
            : vault.error.detail}
        </p>
      )}

      {/* One light hint at a time: first how to start, then where the chosen photos went. */}
      {vault.counts.clutter > 0 ? (
        <Tip key="cleanup" id="cleanup" text={t('tipCleanup', { button: t('cleanupList') })} />
      ) : (
        vault.groups.length > 0 && (
          <Tip key="home" id="home" text={t('tipHome', { button: t('review') })} />
        )
      )}

      {vault.groups.map((g, i) => (
        <GroupCard
          key={g.categoryId}
          i18n={i18n}
          group={g}
          sizes={vault.sizes}
          primary={i === 0}
          onReview={() => onReview(g.categoryId)}
        />
      ))}
      {vault.groups.length === 0 && vault.scan.state !== 'running' && aiFinished(vault) && (
        <p class="empty">{t('allCaught')}</p>
      )}

      <footer class="footer muted">
        <span>{t('footer')}</span>
        {hasData && (
          <button
            class="link"
            onClick={() => {
              if (confirm(t('clearConfirm'))) void vault.clearAll();
            }}
          >
            {t('clearData')}
          </button>
        )}
      </footer>
      <Settings i18n={i18n} />
    </main>
  );
}

const PRIVACY_URL = 'https://github.com/khoimd13/tidy-vault/blob/main/PRIVACY.md';

function Settings({ i18n }: { i18n: I18n }) {
  const { t } = i18n;
  const [reminder, setReminder] = useState(false);
  useEffect(() => {
    void getFlag(REMINDER).then(setReminder);
  }, []);
  return (
    <section class="settings muted">
      <label title={t('reminderHint')}>
        <input
          type="checkbox"
          checked={reminder}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            setReminder(on);
            void setFlag(REMINDER, on);
          }}
        />
        {t('reminder')}
      </label>
      <div class="row" style={{ justifyContent: 'flex-start' }}>
        <LanguagePicker />
        <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
          {t('privacyPolicy')}
        </a>
        <a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">
          {t('licenses')}
        </a>
      </div>
      <p class="legal">{t('notAffiliated')}</p>
    </section>
  );
}

function ScanCard({ vault, i18n }: { vault: Vault; i18n: I18n }) {
  const { t, n } = i18n;
  if (!vault.onPhotos) {
    return (
      <section class="card">
        <p>{t('openPhotosPrompt')}</p>
        <button class="primary" onClick={() => void openGooglePhotos()}>
          {t('openPhotos')}
        </button>
      </section>
    );
  }

  const { state, seen } = vault.scan;
  const running = state === 'running' || state === 'paused';
  const looked = t('lookedAt', { n: n(seen > 0 ? seen : vault.itemCount) });

  if (running) {
    return (
      <section class="card">
        <ScanLoader
          label={state === 'paused' ? t('paused') : t('finding')}
          count={seen > 0 ? seen : vault.itemCount}
          countText={(x) => t('lookedAt', { n: n(x) })}
          paused={state === 'paused'}
        />
        <div class="actions">
          {state === 'running' ? (
            <button onClick={() => void vault.command('scan/pause')}>{t('pause')}</button>
          ) : (
            <button class="primary" onClick={() => void vault.command('scan/resume')}>
              {t('resume')}
            </button>
          )}
          <button onClick={() => void vault.command('scan/cancel')}>{t('stop')}</button>
        </div>
        <p class="hint muted">{t('reviewWhileRuns')}</p>
      </section>
    );
  }

  // After a scan, reviewing is the main job, so the scan controls stay compact.
  if (state === 'done' || state === 'cancelled' || vault.itemCount > 0) {
    const progress = vault.scanProgress;
    const unfinished = progress !== null && !progress.finished;
    return (
      <section class="card">
        <span class="muted">
          {vault.lastScanEnd === 'caught-up'
            ? t('upToDate')
            : unfinished
              ? t('scanPartial', { n: n(progress.seen) })
              : progress?.finished
                ? t('scanComplete', { n: n(progress.seen) })
                : looked}
          {state === 'cancelled' && vault.lastScanEnd !== 'caught-up' && t('stopped')}
        </span>
        <div class="actions">
          <button class="primary" onClick={() => void vault.startScan('update')}>
            {t(unfinished ? 'continueScan' : 'scanChanges')}
          </button>
          <button class="link" onClick={() => void vault.startScan('full')}>
            {t('startOver')}
          </button>
        </div>
        <p class="hint muted">{t(unfinished ? 'scanChangesHintPartial' : 'scanChangesHint')}</p>
      </section>
    );
  }

  return (
    <section class="card">
      <p>{t('scanIntro')}</p>
      <button class="primary" onClick={() => void vault.startScan('full')}>
        {t('findSuggestions')}
      </button>
      <ol class="steps muted">
        <li>{t('step1')}</li>
        <li>{t('step2')}</li>
        <li>{t('step3')}</li>
      </ol>
    </section>
  );
}

interface GroupCardProps {
  i18n: I18n;
  group: SuggestionGroup;
  sizes: Vault['sizes'];
  /** Only the top group gets the filled button, so the screen isn't a wall of lavender. */
  primary: boolean;
  onReview: () => void;
}

function GroupCard({ i18n, group, sizes, primary, onReview }: GroupCardProps) {
  const { t, n } = i18n;
  const name = i18n.category(group.categoryId, categoryById(group.categoryId)?.name);
  const reason = group.topReason ? i18n.reason(group.topReason) : null;
  const space = measureSpace(group.suggestions, sizes);
  // The same two piles as the review screen.
  const could = group.counts.medium + group.counts.low;
  return (
    <section class="card">
      <div class="row">
        <h3>
          {n(group.suggestions.length)} {i18n.inline(name)}
        </h3>
        {space.total > 0 && (
          <span class="space" title={spaceNote(i18n, space)}>
            {formatSpace(i18n, space)}
          </span>
        )}
      </div>
      {group.span && <p class="muted">{span(i18n, group.span)}</p>}
      <div class="strip" aria-hidden="true">
        {group.samples.map((s) => (
          <Thumb key={s.item.id} item={s.item} />
        ))}
      </div>
      {reason && (
        <p class="muted">{t('why', { r: reason.charAt(0).toLowerCase() + reason.slice(1) })}</p>
      )}
      <div class="chips">
        {group.counts.high > 0 && (
          <span class="chip suggest">
            {t('suggestRemove')} · {n(group.counts.high)}
          </span>
        )}
        {could > 0 && (
          <span class="chip could">
            {t('couldRemove')} · {n(could)}
          </span>
        )}
      </div>
      <button class={primary ? 'primary wide' : 'soft wide'} onClick={onReview}>
        {t('review')}
      </button>
    </section>
  );
}

type Space = ReturnType<typeof measureSpace>;

/** Exact ("2.4 GB") when every photo has a real size from Google Photos, else "≈ 2.4 GB". */
function formatSpace(i18n: I18n, space: Space): string {
  return space.exact
    ? formatExactSize(space.bytes, i18n.locale)
    : formatApproxSize(space.bytes, i18n.locale);
}

function spaceNote(i18n: I18n, space: Space): string {
  if (space.exact) return i18n.t('sizesExact');
  if (space.known === 0) return i18n.t('estimateNote');
  return i18n.t('sizesPartial', { known: i18n.n(space.known), total: i18n.n(space.total) });
}

/** True when every photo that can be analysed has been (or the AI is off and rules apply). */
function aiFinished(vault: Vault): boolean {
  const { status, progress } = vault.ai;
  if (status.state === 'unavailable') return vault.itemCount > 0;
  return progress.done > 0 && progress.done + progress.failed >= progress.total;
}

/** The AI status: sparkle loader while waking up or analysing, a quiet line when done. */
function AiLine({ vault, i18n }: { vault: Vault; i18n: I18n }) {
  const { t, n } = i18n;
  const { status, progress } = vault.ai;
  // The page reader found photos but none of their thumbnails: say so plainly instead of
  // looking like there is nothing to clean up.
  const retry = (
    <button class="soft" onClick={vault.retryThumbs}>
      {t('tryAgain')}
    </button>
  );
  if (progress.total === 0 && progress.noThumbnail > 0) {
    if (vault.findingThumbs || vault.scan.state === 'running') {
      return <AiSparkle label={t('gettingPhotos')} />;
    }
    return (
      <div class="notice stack" role="alert">
        {t('noThumbs', { n: n(progress.noThumbnail) })}
        {retry}
      </div>
    );
  }
  if (status.state === 'ready' && progress.done === 0 && progress.failed > 0) {
    if (vault.findingThumbs) return <AiSparkle label={t('gettingPhotos')} />;
    return (
      <div class="notice stack" role="alert">
        {t('noneLoaded', { n: n(progress.failed) })}
        {retry}
      </div>
    );
  }
  if (status.state === 'unavailable') {
    return (
      <p class="notice" title={status.message}>
        {t('aiUnavailable')}
      </p>
    );
  }
  if (status.state === 'loading') {
    // Saved results already show; only mention loading when there's new work waiting for it.
    return progress.done < progress.total ? <AiSparkle label={t('aiWaking')} /> : null;
  }
  const left = progress.total - progress.done - progress.failed;
  if (left > 0) {
    return (
      <AiSparkle
        label={t('aiAnalysing')}
        detail={t('ofN', { a: n(progress.done), b: n(progress.total) })}
        progress={progress.done / Math.max(1, progress.total)}
      />
    );
  }
  if (progress.done === 0) return null;
  // Not counted while their image links are still being looked up.
  const missed = vault.findingThumbs ? 0 : progress.failed + progress.noThumbnail;
  return (
    <p class="ai muted">
      {t('aiDone', {
        n: n(progress.done - progress.videosDone),
        v: n(progress.videosDone),
      })}
      {missed > 0 && t('aiFailed', { n: n(missed) })}.
      {vault.learnedFrom > 0 && t('tuned', { n: n(vault.learnedFrom) })}
      {missed > 0 && (
        <>
          {' '}
          <button class="link" onClick={vault.retryThumbs}>
            {t('tryAgain')}
          </button>
        </>
      )}
    </p>
  );
}

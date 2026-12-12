'use client';

import {useCallback, useEffect, useRef, useState, useTransition} from 'react';
import {useTranslations} from 'next-intl';
import type {StatkeeperWorkbench, StatkeeperWorkbenchCommand, WorkbenchOccurrence} from '@/courtside/services/statkeeper-workbench';
import type {StatkeeperClockAnnotation} from '@/courtside/core/statkeeper-event-ledger';
import type {StatkeeperCoverageDeclaration} from '@/courtside/core/statkeeper-coverage';
import type {CaptureVideoController} from '@/courtside/adapters/youtube/iframe-player';
import {formatWorkbenchTime, parseWorkbenchClock} from '@/courtside/core/statkeeper-workbench-input';
import {executeStatkeeperAction, reloadStatkeeperWorkbench} from './actions';
import {CaptureVideo} from './video';

export function StatkeeperWorkbenchScreen({initial, locale}: {initial: StatkeeperWorkbench; locale: 'en' | 'fr'}) {
  const [data, setData] = useState(initial);
  return data.session
    ? <Capture key={data.session.workingRevisionId} data={data} setData={setData} locale={locale}/>
    : <Preflight data={data} setData={setData} locale={locale}/>;
}

function useCommands(data: StatkeeperWorkbench, setData: (data: StatkeeperWorkbench) => void,
  onAccepted?: (command: StatkeeperWorkbenchCommand, next: StatkeeperWorkbench) => void) {
  const t = useTranslations('Statkeeper');
  const [state, setState] = useState<'idle' | 'pending' | 'saved' | 'retryable' | 'rejected' | 'refreshRequired'>('idle');
  const [message, setMessage] = useState('');
  const [, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [pending, setPending] = useState<StatkeeperWorkbenchCommand | null>(null);
  const recoveryKey = data.session ? `statkeeper:publish:${data.session.recoveryKey}` : null;
  const [restoring, setRestoring] = useState(Boolean(recoveryKey));
  useEffect(() => {
    if (!recoveryKey) return;
    const restore = window.setTimeout(() => {
      try {
        const saved = sessionStorage.getItem(recoveryKey);
        if (saved) {
          const request: StatkeeperWorkbenchCommand = JSON.parse(saved);
          if (request.type === 'publish_statkeeper_revision' && request.captureSessionId === data.session?.id) {
            setPending(request); setState('retryable'); setMessage(t('publicationPending'));
          }
        }
      } catch { setMessage(t('storageUnavailable')); }
      finally { setRestoring(false); }
    }, 0);
    return () => window.clearTimeout(restore);
  }, [recoveryKey, data.session?.id, t]);
  useEffect(() => {
    if (state !== 'pending' && state !== 'retryable') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    const blockNavigation = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (link && link.target !== '_blank') { event.preventDefault(); event.stopPropagation(); }
    };
    const blockLeagueChange = (event: SubmitEvent) => {
      if (event.target instanceof HTMLFormElement && event.target.dataset.statkeeperNavigation !== undefined) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', blockNavigation, true);
    document.addEventListener('submit', blockLeagueChange, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', blockNavigation, true);
      document.removeEventListener('submit', blockLeagueChange, true);
    };
  }, [state]);
  function dispatch(command: StatkeeperWorkbenchCommand) {
    if (inFlight.current || restoring || (state === 'retryable' && command !== pending)) return;
    inFlight.current = true;
    // Snapshot once: retry never resamples the moving player or edited form.
    const request = JSON.parse(JSON.stringify(command)) as StatkeeperWorkbenchCommand;
    const publishing = request.type === 'publish_statkeeper_revision';
    const correction = request.type === 'begin_statkeeper_correction' || request.type === 'discard_statkeeper_correction';
    const retryMessage = t(publishing ? 'publicationPending' : correction ? 'correctionPending' : 'retryable');
    if (publishing && recoveryKey) {
      try { sessionStorage.setItem(recoveryKey, JSON.stringify(request)); }
      catch { inFlight.current = false; setMessage(t('storageUnavailable')); return; }
    }
    setPending(request); setState('pending'); setMessage(t('pending'));
    startTransition(async () => {
      try {
        const response = await executeStatkeeperAction(data.game.id, request);
        if (publishing && response.status === 'accepted'
          && (response.commandId !== request.commandId || !response.publicationId)) throw new Error('Missing publication receipt');
        if (publishing && recoveryKey && response.status !== 'retryable') sessionStorage.removeItem(recoveryKey);
        if (response.status === 'accepted') {
          setPending(null);
          if (response.data) { setData(response.data); onAccepted?.(request, response.data); setState('saved'); setMessage(t('saved')); }
          else { setState('refreshRequired'); setMessage(t('savedRefresh')); }
        } else if (response.status === 'retryable') { setState('retryable'); setMessage(retryMessage); }
        else {
          setState('rejected');
          const conflict = response.participationConflict;
          setMessage(conflict ? t('participationConflict', {
            player: data.participants.find((p) => p.rosterMembershipId === conflict.rosterMembershipId)?.displayName ?? t('unknown'),
            time: formatWorkbenchTime(conflict.evidenceTimestampMs)
          }) : response.rule.startsWith('authorization') ? t('accessChanged')
            : response.rule === 'statkeeper.correction.state' || response.rule === 'statkeeper.correction.stale_publication' ? t('correctionChanged')
            : response.rule === 'statkeeper.occurrence.void_reason' ? t('voidReasonRequired')
            : response.rule === 'statkeeper.correction.reason' ? t('invalidCorrectionReason')
            : response.rule === 'statkeeper.publication.dnp_points' ? t('dnpPoints')
            : response.rule === 'statkeeper.publication.stale_lines' ? t('staleLines')
            : response.rule === 'statkeeper.coverage.stale' ? t('coverageStale')
            : response.rule === 'statkeeper.coverage.not_reviewed' ? t('warning_coverage_not_reviewed')
            : response.rule.includes('stale') || response.rule.includes('preflight_changed') ? t('stale')
              : response.rule.includes('possession') ? t('possessionConflict') : t('rejected'));
        }
      } catch { setState('retryable'); setMessage(retryMessage); }
      finally { inFlight.current = false; }
    });
  }
  function reload() {
    if (inFlight.current || state === 'retryable') return;
    inFlight.current = true;
    startTransition(async () => {
      try {
        const next = await reloadStatkeeperWorkbench(data.game.id);
        if (next) { setData(next); setState('idle'); setMessage(t('reloaded')); setPending(null); }
        else { setState('refreshRequired'); setMessage(t('refreshFailed')); }
      } catch { setState('refreshRequired'); setMessage(t('refreshFailed')); }
      finally { inFlight.current = false; }
    });
  }
  const locked = restoring || state === 'pending' || state === 'retryable' || state === 'refreshRequired';
  const feedback = <div className="sk-feedback" role="status" aria-live="polite">
    <span>{message || t('ready')}</span>
    {state === 'retryable' ? <button type="button" onClick={() => pending && dispatch(pending)}>{t(pending?.type === 'publish_statkeeper_revision' ? 'reconcile' : 'retry')}</button> : null}
    {state === 'rejected' || state === 'refreshRequired' ? <button type="button" onClick={reload}>{t('reload')}</button> : null}
    {pending && ['pending', 'retryable', 'rejected'].includes(state) ? <details><summary>{t('provisional')}</summary><pre>{JSON.stringify(pending, null, 2)}</pre></details> : null}
  </div>;
  return {dispatch, locked, feedback, state, inFlight};
}

type Props = {data: StatkeeperWorkbench; setData: (data: StatkeeperWorkbench) => void; locale: 'en' | 'fr'};
function Preflight({data, setData, locale}: Props) {
  const t = useTranslations('Statkeeper');
  const [video, setVideo] = useState('');
  const [dnp, setDnp] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const commands = useCommands(data, setData);
  return <section className="sk-panel"><h2>{t('preflight')}</h2>
    <h3>{data.game.homeTeamName} {data.game.homeScore}–{data.game.awayScore} {data.game.awayTeamName}</h3>
    <p>{data.game.seasonName} · {t('rosterBasis')}: {data.game.eligibilityAt}</p>
    {!data.profile ? <p role="alert">{t('noProfile')}</p> : <>
      <p>{t('profileVersion')}: {data.profileVersionNumber}</p>
      <p>{data.profile.projectedStatistics.map((s) => s.fullLabel[locale]).join(' · ')}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (commands.locked || !confirmed) return;
        commands.dispatch({type: 'start_statkeeper_session', commandId: crypto.randomUUID(), gameId: data.game.id,
          youtubeMedia: {kind: 'url', value: video}, didNotPlayRosterMembershipIds: dnp,
          confirmedProfileVersionId: data.profileVersionId!, confirmedRosterMembershipIds: data.participants.map((p) => p.rosterMembershipId)});
      }}><fieldset disabled={commands.locked}>
        <label>{t('youtubeUrl')}<input type="url" value={video} onChange={(e) => setVideo(e.target.value)} required/></label>
        <p>{t('dnpHelp')}</p>
        <div className="sk-teams">{[data.game.homeTeamId, data.game.awayTeamId].map((teamId) => <fieldset key={teamId}>
          <legend>{teamId === data.game.homeTeamId ? data.game.homeTeamName : data.game.awayTeamName}</legend>
          {data.participants.filter((p) => p.seasonTeamId === teamId).map((p) => <label className="sk-check" key={p.rosterMembershipId}>
            <input type="checkbox" checked={dnp.includes(p.rosterMembershipId)} onChange={(e) => {setConfirmed(false); setDnp(e.target.checked ? [...dnp, p.rosterMembershipId] : dnp.filter((id) => id !== p.rosterMembershipId));}}/>
            {p.displayName} — {t('dnp')}
          </label>)}
        </fieldset>)}</div>
        <label className="sk-check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required/>{t('confirmParticipation')}</label>
        <button type="submit" disabled={!confirmed}>{t('start')}</button>
      </fieldset></form>
    </>}{commands.feedback}
  </section>;
}

function Capture({data, setData, locale}: Props) {
  const t = useTranslations('Statkeeper');
  const session = data.session!, profile = data.profile!;
  const video = useRef<CaptureVideoController | null>(null);
  const [initialPosition] = useState(session.progress.playbackOffsetMs);
  const [videoReady, setVideoReady] = useState(false);
  const [videoMs, setVideoMs] = useState(initialPosition);
  const [periodKind, setPeriodKind] = useState(session.progress.period.kind);
  const [periodOrdinal, setPeriodOrdinal] = useState(String(session.progress.period.ordinal));
  const [clockState, setClockState] = useState(session.progress.clock.state);
  const [clockText, setClockText] = useState(session.progress.clock.state === 'unavailable' ? '' : formatWorkbenchTime(session.progress.clock.remainingMs));
  const [clockReason, setClockReason] = useState('reason' in session.progress.clock ? session.progress.clock.reason ?? '' : '');
  const [selectedTeam, setSelectedTeam] = useState(session.progress.selectedSeasonTeamId ?? session.possession.find((p) => p.endMediaOffsetMs === null)?.possessingSeasonTeamId ?? data.game.homeTeamId);
  const [selectedPlayer, setSelectedPlayer] = useState<string | null>(null);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string,string>>({});
  const [edit, setEdit] = useState<WorkbenchOccurrence | null>(null);
  const [editTimestamp, setEditTimestamp] = useState('');
  const [windowStart, setWindowStart] = useState('');
  const [windowEnd, setWindowEnd] = useState('');
  const [note, setNote] = useState('');
  const [inputError, setInputError] = useState('');
  const [promptPossession, setPromptPossession] = useState(false);
  const previousOpen = useRef(session.possession.find((p) => p.endMediaOffsetMs === null)?.possessingSeasonTeamId);
  const commands = useCommands(data, setData, (command, next) => {
    const open = next.session?.possession.find((p) => p.endMediaOffsetMs === null)?.possessingSeasonTeamId;
    if (open && open !== previousOpen.current) setSelectedTeam(open);
    previousOpen.current = open;
    if (command.type === 'record_statkeeper_occurrence' || command.type === 'revise_statkeeper_occurrence') {
      const key = command.type === 'record_statkeeper_occurrence' ? command.actionKey : command.replacement.actionKey;
      setPromptPossession(profile.captureActions.find((a) => a.actionKey === key)?.possessionEffect === 'prompt');
      setActionKey(null); setSelectedPlayer(null); setSelections({}); setEdit(null); setNote('');
    }
    if (command.type === 'replace_statkeeper_participation') {
      setSelectedPlayer(null); setSelections({}); setActionKey(null); setEdit(null);
    }
    if (command.type === 'set_statkeeper_possession') setPromptPossession(false);
  });
  const editable = ['capturing', 'in_review', 'verified'].includes(session.status);
  const locked = commands.locked || !editable;
  const onController = useCallback((controller: CaptureVideoController | null) => {video.current = controller; setVideoReady(controller !== null);}, []);
  const openTeam = session.possession.find((p) => p.endMediaOffsetMs === null)?.possessingSeasonTeamId ?? null;
  const appeared = data.participants.filter((p) => p.participationStatus === 'appeared');
  const action = profile.captureActions.find((a) => a.actionKey === actionKey);

  function clock(): StatkeeperClockAnnotation {
    if (clockState === 'unavailable') { if (!clockReason.trim()) throw new Error('reason'); return {state: 'unavailable', reason: clockReason}; }
    const remainingMs = parseWorkbenchClock(clockText);
    return clockState === 'exact' ? {state: 'exact', remainingMs} : {state: 'estimated', remainingMs, reason: clockReason || null};
  }
  function position() { if (!video.current) throw new Error('video'); return video.current.currentTimeMs(); }
  function base() { return {commandId: crypto.randomUUID(), captureSessionId: session.id, expectedLedgerVersion: session.ledgerVersion}; }
  function safely(work: () => void) { try { setInputError(''); work(); } catch { setInputError(t('invalidInput')); } }
  function saveProgress(automatic = false) {
    if (locked || commands.inFlight.current || !videoReady || (automatic && (edit || commands.state === 'rejected'))) return;
    try {
      const playbackOffsetMs = position(), currentClock = clock();
      const progress = {playbackOffsetMs, period: {kind: periodKind, ordinal: Number(periodOrdinal)}, clock: currentClock, selectedSeasonTeamId: selectedTeam};
      if (automatic && JSON.stringify(progress) === JSON.stringify(session.progress)) return;
      commands.dispatch({type: 'save_statkeeper_progress', commandId: crypto.randomUUID(), captureSessionId: session.id, expectedProgressVersion: session.progressVersion, ...progress});
    } catch { if (!automatic) setInputError(t('invalidInput')); }
  }
  const autosave = useRef(() => {});
  useEffect(() => { autosave.current = () => saveProgress(true); });
  useEffect(() => {
    const tick = window.setInterval(() => { try { if (video.current) setVideoMs(video.current.currentTimeMs()); } catch { setVideoReady(false); } }, 500);
    const save = window.setInterval(() => autosave.current(), 15000);
    return () => {clearInterval(tick); clearInterval(save);};
  }, []);
  function record(key: string, actors: Record<string,string>) {
    if (locked) return;
    safely(() => {
      const replacement = {actionKey: key, evidenceTimestampMs: edit ? parseWorkbenchClock(editTimestamp) : position(),
        evidenceWindow: edit && (windowStart || windowEnd) ? {startMs: parseWorkbenchClock(windowStart), endMs: parseWorkbenchClock(windowEnd)} : null,
        period: {kind: periodKind, ordinal: Number(periodOrdinal)}, clock: clock(),
        participantSelections: Object.entries(actors).filter(([,id]) => id).map(([roleKey, playerId]) => ({roleKey, playerId})), operatorNote: note || null};
      commands.dispatch(edit ? {type: 'revise_statkeeper_occurrence', ...base(), occurrenceId: edit.occurrenceId, expectedOccurrenceRevisionId: edit.revisionId, replacement}
        : {type: 'record_statkeeper_occurrence', ...base(), occurrenceId: crypto.randomUUID(), ...replacement});
    });
  }
  function chooseAction(key: string) {
    const chosen = profile.captureActions.find((a) => a.actionKey === key)!;
    const actors = selectedPlayer ? {[chosen.participantSlots.find((s) => s.primary)!.roleKey]: selectedPlayer} : {};
    setActionKey(key); setSelections(actors);
    if (!edit && chosen.participantSlots.length === 1 && selectedPlayer) record(key, actors);
  }
  function seek(ms: number) { video.current?.seek(ms); video.current?.pause(); setVideoMs(ms); }
  function beginEdit(occurrence: WorkbenchOccurrence) {
    seek(occurrence.evidenceTimestampMs); setEdit(occurrence); setActionKey(occurrence.actionKey);
    setSelections(Object.fromEntries(occurrence.participantSelections.map((p) => [p.roleKey, p.playerId])));
    const primary = profile.captureActions.find(a => a.actionKey === occurrence.actionKey)?.participantSlots.find(slot => slot.primary);
    const selected = occurrence.participantSelections.find(actor => actor.roleKey === primary?.roleKey)?.playerId ?? null;
    setSelectedPlayer(selected);
    const team = appeared.find((p) => p.playerId === selected)?.seasonTeamId; if (team) setSelectedTeam(team);
    setPeriodKind(occurrence.period.kind); setPeriodOrdinal(String(occurrence.period.ordinal)); setClockState(occurrence.clock.state);
    setClockText(occurrence.clock.state === 'unavailable' ? '' : formatWorkbenchTime(occurrence.clock.remainingMs));
    setClockReason('reason' in occurrence.clock ? occurrence.clock.reason ?? '' : '');
    setEditTimestamp(formatWorkbenchTime(occurrence.evidenceTimestampMs)); setWindowStart(occurrence.evidenceWindow ? formatWorkbenchTime(occurrence.evidenceWindow.startMs) : '');
    setWindowEnd(occurrence.evidenceWindow ? formatWorkbenchTime(occurrence.evidenceWindow.endMs) : ''); setNote(occurrence.operatorNote ?? '');
  }
  const teamName = (id: string | null) => id === data.game.homeTeamId ? data.game.homeTeamName : id === data.game.awayTeamId ? data.game.awayTeamName : t('unknown');
  const selectedPlayerTeam = appeared.find((p) => p.playerId === selectedPlayer)?.seasonTeamId;
  // An edit may reverse the play's own automatic switch. The server validates its historical possession.
  const actionAvailable = (availability: string) => Boolean(edit) || availability === 'either' || Boolean(openTeam && selectedPlayerTeam
    && ((availability === 'offense') === (selectedPlayerTeam === openTeam)));

  return <section>
    <h2>{data.game.homeTeamName} {data.game.homeScore}–{data.game.awayScore} {data.game.awayTeamName}</h2>
    <p>{t(session.status)} · {t('profileVersion')} {data.profileVersionNumber}</p>
    {commands.feedback}{inputError ? <p role="alert">{inputError}</p> : null}
    <CorrectionControls session={session} locked={commands.locked} dispatch={commands.dispatch}/>
    <div className="sk-grid"><section className="sk-panel">
      <CaptureVideo videoId={session.videoId} initialMs={initialPosition} onController={onController}/>
      {!videoReady ? <p role="alert">{t('videoUnavailable')} <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(session.videoId)}&t=${Math.floor(videoMs / 1000)}s`} target="_blank" rel="noreferrer">{t('openYouTube')}</a></p> : null}
      <div className="sk-row"><button disabled={!videoReady} onClick={() => video.current?.play()}>{t('play')}</button><button disabled={!videoReady} onClick={() => video.current?.pause()}>{t('pause')}</button>
        <button disabled={!videoReady} onClick={() => safely(() => seek(Math.max(0, position() - 5000)))}>−5 s</button><button disabled={!videoReady} onClick={() => safely(() => seek(position() + 5000))}>+5 s</button><output aria-label={t('videoTime')}>{formatWorkbenchTime(videoMs)}</output></div>
      <fieldset disabled={locked} className="sk-row"><legend>{t('basketballTime')}</legend>
        <label>{t('periodKind')}<select value={periodKind} onChange={(e) => setPeriodKind(e.target.value as typeof periodKind)}><option value="regulation">{t('regulation')}</option><option value="overtime">{t('overtime')}</option></select></label>
        <label>{t('period')}<input type="number" min={1} max={periodKind === 'regulation' ? profile.regulationPeriodCount : undefined} value={periodOrdinal} onChange={(e) => setPeriodOrdinal(e.target.value)}/></label>
        <label>{t('clockState')}<select value={clockState} onChange={(e) => setClockState(e.target.value as typeof clockState)}>{['exact','estimated','unavailable'].map((s) => <option key={s} value={s}>{t(s)}</option>)}</select></label>
        {clockState !== 'unavailable' ? <label>{t('clock')}<input value={clockText} placeholder="10:00" onChange={(e) => setClockText(e.target.value)}/></label> : null}
        {clockState !== 'exact' ? <label>{t('clockReason')}<input value={clockReason} onChange={(e) => setClockReason(e.target.value)} required={clockState === 'unavailable'}/></label> : null}
      </fieldset>
      <p>{t('clockHelp')}</p><button disabled={locked || !videoReady} onClick={() => saveProgress()}>{t('saveProgress')}</button><p>{t('progressHelp')}</p>
    </section><section className="sk-panel">
      <h3>{t('possession')}: {teamName(openTeam)}</h3>
      {promptPossession ? <p role="status">{t('possessionPrompt')}</p> : null}
      <div className="sk-row">{[data.game.homeTeamId,data.game.awayTeamId].map((id) => <button key={id} disabled={locked || !videoReady || id === openTeam}
        onClick={() => safely(() => commands.dispatch({type: 'set_statkeeper_possession', ...base(), change: {kind: 'set_current', seasonTeamId: id, mediaOffsetMs: position()}}))}>{t('givePossession', {team: teamName(id)})}</button>)}
        <button disabled={locked || !videoReady || !session.previousPossession} onClick={() => safely(() => commands.dispatch({type: 'set_statkeeper_possession', ...base(), change: {kind: 'replace_basis', mediaOffsetMs: position(), sequences: session.previousPossession!}}))}>{t('undoPossession')}</button>
      </div>
      <div className="sk-teams">{[openTeam ?? selectedTeam, ...[data.game.homeTeamId, data.game.awayTeamId].filter((id) => id !== (openTeam ?? selectedTeam))].map((id) => <fieldset key={id} className={id === openTeam ? 'sk-prominent' : ''} disabled={locked}>
        <legend>{teamName(id)}{id === openTeam ? ` · ${t('offense')}` : ''}</legend>
        {appeared.filter((p) => p.seasonTeamId === id).map((p) => <button type="button" key={p.playerId} aria-pressed={selectedPlayer === p.playerId} onClick={() => {setSelectedTeam(id); setSelectedPlayer(p.playerId); if (action) setSelections({...selections, [action.participantSlots.find((s) => s.primary)!.roleKey]: p.playerId});}}>{p.displayName}</button>)}
      </fieldset>)}</div>
      <h3>{edit ? t('editOccurrence') : t('chooseAction')}</h3>
      <div className="sk-row">{profile.captureActions.map((a) => <button key={a.actionKey} data-action-key={a.actionKey} disabled={locked || !selectedPlayer || !actionAvailable(a.availability) || (!videoReady && !edit)} aria-pressed={actionKey === a.actionKey} onClick={() => chooseAction(a.actionKey)}>{a.label[locale]}</button>)}</div>
      {!openTeam ? <p>{t('establishPossession')}</p> : null}
      {action ? <form onSubmit={(e) => {e.preventDefault(); record(action.actionKey, selections);}}><fieldset disabled={locked}>
        {action.participantSlots.map((slot) => <label key={slot.roleKey}>{slot.label[locale]}{slot.presence === 'optional' ? ` (${t('optional')})` : ''}<select aria-label={slot.label[locale]} value={selections[slot.roleKey] ?? ''} required={slot.presence === 'required'}
          onChange={(e) => setSelections({...selections, [slot.roleKey]: e.target.value})}><option value="">{t('selectPlayer')}</option>{appeared.filter((p) => edit || slot.teamRelationship === 'either' || (openTeam && ((slot.teamRelationship === 'possessing') === (p.seasonTeamId === openTeam))))
            .map((p) => <option key={p.playerId} value={p.playerId}>{p.displayName} · {teamName(p.seasonTeamId)}</option>)}</select></label>)}
        {edit ? <><label>{t('evidenceTime')}<input value={editTimestamp} onChange={(e) => setEditTimestamp(e.target.value)} required/></label><button type="button" disabled={!videoReady} onClick={() => safely(() => setEditTimestamp(formatWorkbenchTime(position())))}>{t('useVideoTime')}</button>
          <label>{t('windowStart')}<input value={windowStart} onChange={(e) => setWindowStart(e.target.value)}/></label><label>{t('windowEnd')}<input value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)}/></label></> : null}
        <label>{t('note')}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)}/></label>
        <button type="submit" disabled={!edit && !videoReady}>{edit ? t('saveCorrection') : t('record')}</button>
        <button type="button" onClick={() => {setEdit(null); setActionKey(null); setSelections({});}}>{t('cancel')}</button>
      </fieldset></form> : null}
    </section></div>
    <section className="sk-panel"><h3>{t('history')}</h3><div className="table-wrap"><table><thead><tr><th>{t('videoTime')}</th><th>{t('player')}</th><th>{t('action')}</th><th>{t('status')}</th><th>{t('correction')}</th></tr></thead><tbody>
      {session.occurrences.map((o) => <tr key={o.revisionId}><td><button disabled={!videoReady} onClick={() => seek(o.evidenceTimestampMs)}>{formatWorkbenchTime(o.evidenceTimestampMs)}</button></td>
        <td>{o.participantSelections.map((a) => data.participants.find((p) => p.playerId === a.playerId)?.displayName).join(', ')}</td>
        <td>{profile.captureActions.find((a) => a.actionKey === o.actionKey)?.label[locale] ?? t('unknown')}</td><td>{t(o.disposition)} · {t('revision')} {o.revisionNumber}</td>
        <td><button disabled={locked || !o.actionKey} onClick={() => beginEdit(o)}>{t('edit')}</button>{' '}
          <VoidControls occurrence={o} locked={locked} onVoid={(reason) => commands.dispatch({
            type: 'void_statkeeper_occurrence', ...base(), occurrenceId: o.occurrenceId,
            expectedOccurrenceRevisionId: o.revisionId, reason
          })}/>
        </td></tr>)}
    </tbody></table></div></section>
    {['capturing', 'in_review'].includes(session.status) &&
      <ParticipationEditor key={session.ledgerVersion} data={data} locked={locked} dispatch={commands.dispatch}/>}
    <Review key={JSON.stringify([session.coverage, session.verification])} data={data} locale={locale} locked={locked} dispatch={commands.dispatch}/>
  </section>;
}

function CorrectionControls({session, locked, dispatch}: {
  session: NonNullable<StatkeeperWorkbench['session']>; locked: boolean; dispatch: (command: StatkeeperWorkbenchCommand) => void;
}) {
  const t = useTranslations('Statkeeper');
  const [reason, setReason] = useState('');
  const expectedPublicationId = session.publicationId;
  if (!expectedPublicationId) return null;
  const target = {captureSessionId: session.id, expectedLedgerVersion: session.ledgerVersion, expectedPublicationId};
  if (session.status === 'published') {
    return <section className="sk-panel">
      <p>{t('beginCorrectionHelp')}</p>
      <form className="sk-row" onSubmit={(event) => {
        event.preventDefault();
        if (!locked) dispatch({type: 'begin_statkeeper_correction', ...target, commandId: crypto.randomUUID(), reason: reason.trim() || null});
      }}>
        <label>{t('correctionReason')}<input disabled={locked} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}/></label>
        <button type="submit" disabled={locked}>{t('beginCorrection')}</button>
      </form>
    </section>;
  }
  if (session.status !== 'in_review' && session.status !== 'verified') return null;
  return <section className="sk-panel">
    <p>{t('correctionInProgress')}</p>
    <button type="button" disabled={locked} onClick={() => {
      if (window.confirm(t('confirmDiscard'))) {
        dispatch({type: 'discard_statkeeper_correction', ...target, commandId: crypto.randomUUID()});
      }
    }}>{t('discardCorrection')}</button>
  </section>;
}

function VoidControls({occurrence, locked, onVoid}: {
  occurrence: WorkbenchOccurrence; locked: boolean; onVoid: (reason: string | null) => void;
}) {
  const t = useTranslations('Statkeeper');
  const [reason, setReason] = useState<string | null>(null);
  if (reason === null) {
    return <button type="button" disabled={locked || occurrence.disposition === 'void'} onClick={() => {
      if (occurrence.publishedEvidence) setReason('');
      else if (window.confirm(t('confirmVoid'))) onVoid(null);
    }}>{t('voidAction')}</button>;
  }
  return <form onSubmit={(event) => {
    event.preventDefault();
    if (!locked && reason.trim()) onVoid(reason.trim());
  }}>
    <label>{t('voidReason')}<input disabled={locked} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required/></label>
    <button type="submit" disabled={locked || !reason.trim()}>{t('confirmPublishedVoid')}</button>
    <button type="button" disabled={locked} onClick={() => setReason(null)}>{t('cancel')}</button>
  </form>;
}

function ParticipationEditor({data, locked, dispatch}: {
  data: StatkeeperWorkbench; locked: boolean; dispatch: (command: StatkeeperWorkbenchCommand) => void;
}) {
  const t = useTranslations('Statkeeper');
  const session = data.session!;
  const [dnp, setDnp] = useState(() => new Set(data.participants
    .filter((p) => p.participationStatus === 'did_not_play').map((p) => p.rosterMembershipId)));
  const changed = data.participants.some((p) => dnp.has(p.rosterMembershipId) !== (p.participationStatus === 'did_not_play'));
  function toggle(id: string) {
    setDnp((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  return <details className="sk-panel"><summary>{t('correctParticipation')}</summary>
    <p>{t('dnpHelp')}</p>
    <fieldset disabled={locked}><legend>{t('participation')}</legend><div className="sk-teams">
      {[data.game.homeTeamId, data.game.awayTeamId].map((id) => <fieldset key={id}>
        <legend>{id === data.game.homeTeamId ? data.game.homeTeamName : data.game.awayTeamName}</legend>
        {data.participants.filter((p) => p.seasonTeamId === id).map((p) => <label className="sk-check" key={p.rosterMembershipId}>
          <input type="checkbox" checked={dnp.has(p.rosterMembershipId)} onChange={() => toggle(p.rosterMembershipId)}/>
          {p.displayName} — {t('dnp')}
        </label>)}
      </fieldset>)}
    </div><button disabled={!changed} onClick={() => dispatch({
      type: 'replace_statkeeper_participation', commandId: crypto.randomUUID(), captureSessionId: session.id,
      expectedLedgerVersion: session.ledgerVersion, didNotPlayRosterMembershipIds: [...dnp]
    })}>{t('saveParticipation')}</button></fieldset>
  </details>;
}

function Review({data, locale, locked, dispatch}: {data: StatkeeperWorkbench; locale: 'en' | 'fr'; locked: boolean; dispatch: (command: StatkeeperWorkbenchCommand) => void}) {
  const t = useTranslations('Statkeeper'), session = data.session!, profile = data.profile!;
  const [coverage, setCoverage] = useState<readonly StatkeeperCoverageDeclaration[]>(session.coverage);
  const [accepted, setAccepted] = useState(false);
  const [reason, setReason] = useState('');
  const mismatch = session.preview.discrepancyAcceptanceRequired;
  const verified = session.verification;
  return <section className="sk-panel"><h3>{t('review')}</h3>
    <p>{t(session.status === 'published' ? 'publishedRevision' : session.status === 'verified'
      ? verified ? 'verifiedRevision' : 'staleVerification' : 'previewOnly')}</p>
    {session.status === 'capturing' ? <button disabled={locked} onClick={() => dispatch({type: 'submit_statkeeper_for_review', commandId: crypto.randomUUID(), captureSessionId: session.id, expectedLedgerVersion: session.ledgerVersion})}>{t('submitReview')}</button> : null}
    {session.preview.coverageStale ? <p role="alert">{t('coverageStale')}</p> : null}
    <fieldset disabled={locked || session.status !== 'in_review'}><legend>{t('coverage')}</legend>
      {profile.coverageGroups.map((group) => { const declaration = coverage.find((d) => d.coverageGroupKey === group.coverageGroupKey)!;
        function replace(next: StatkeeperCoverageDeclaration) {setCoverage(coverage.map((d) => d.coverageGroupKey === group.coverageGroupKey ? next : d));}
        return <div className="sk-row" key={group.coverageGroupKey}><label>{group.label[locale]}<select aria-label={group.label[locale]} value={declaration.status} onChange={(e) => {
          const status = e.target.value as StatkeeperCoverageDeclaration['status']; replace({...declaration, status, gaps: status === 'partial' ? [{reasonKey: 'other', explanation: '', period: null, clockRange: null, mediaRange: null}] : []});
        }}>{['not_reviewed','complete','partial'].map((s) => <option key={s} value={s}>{t(s)}</option>)}</select></label>
          {declaration.status === 'partial' ? <label>{t('gapReason')}<input required value={declaration.gaps[0]?.explanation ?? ''} onChange={(e) => replace({...declaration, gaps: [{...declaration.gaps[0]!, explanation: e.target.value}, ...declaration.gaps.slice(1)]})}/></label> : null}
        </div>;
      })}<button onClick={() => dispatch({type: 'replace_statkeeper_coverage', commandId: crypto.randomUUID(), captureSessionId: session.id, expectedLedgerVersion: session.ledgerVersion, declarations: coverage})}>{t('saveCoverage')}</button>
    </fieldset>
    <div className="table-wrap"><table><thead><tr><th>{t('player')}</th>{profile.projectedStatistics.map((s) => <th key={s.statKey}>{s.shortLabel[locale]}</th>)}</tr></thead><tbody>{session.preview.playerLines.map((line) => <tr key={line.playerId}>
      <th>{data.participants.find((p) => p.playerId === line.playerId)?.displayName}</th>{line.values.map((v) => <td key={v.statKey}>{v.recordedValue ?? '—'} · {t(v.coverageStatus)}</td>)}</tr>)}</tbody></table></div>
    {session.status !== 'published' && <p>{t('previewHelp')}</p>}
    {session.preview.teams.map((team) => <p key={team.seasonTeamId}>{team.seasonTeamId === data.game.homeTeamId ? data.game.homeTeamName : data.game.awayTeamName}: {t('recordedPoints')} {team.recordedPoints} / {t(session.status === 'published' ? 'publishedOfficialPoints' : 'officialPoints')} {team.officialPoints}</p>)}
    <ul>{session.preview.warnings.map((w,i) => <li key={i}>{t(`warning_${w.code}`)}</li>)}</ul>
    {session.status === 'in_review' &&
      <button disabled={locked || !session.preview.readyForVerification || JSON.stringify(coverage) !== JSON.stringify(session.coverage)}
        onClick={() => dispatch({type: 'verify_statkeeper_revision', commandId: crypto.randomUUID(),
          captureSessionId: session.id, expectedLedgerVersion: session.ledgerVersion})}>{t('verifyRevision')}</button>}
    {verified && <fieldset disabled={locked}><legend>{t('publication')}</legend>
      <p>{t(session.publicationId ? 'republicationHelp' : 'publicationHelp')}</p>
      {mismatch && <>
        <label><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)}/>{t('acceptDiscrepancy')}</label>
        <label>{t('discrepancyReason')}<input value={reason} onChange={e => setReason(e.target.value)} required/></label>
      </>}
      <button disabled={mismatch && (!accepted || !reason.trim())} onClick={() => dispatch({
        type: 'publish_statkeeper_revision', commandId: crypto.randomUUID(), captureSessionId: session.id,
        expectedLedgerVersion: session.ledgerVersion, expectedLedgerBasisHash: verified.ledgerBasisHash,
        expectedProjectionHash: verified.projectionHash, acceptDiscrepancy: mismatch && accepted,
        reason: mismatch ? reason.trim() : null
      })}>{t(session.publicationId ? 'publishCorrection' : 'publishRevision')}</button>
    </fieldset>}
  </section>;
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  QrCode,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import jsQR from 'jsqr';
import { api } from '../services/api';
import { AlertBanner, Modal } from '../components/StatusFeedback';
import { QrPassCard } from '../components/QrPassCard';
import { getFamilyDisplayName } from '../utils/seatingRules';

export function CheckInPage({
  guests = [],
  families = [],
  tables = [],
  capacityRequests = [],
  recentCheckins = [],
  isAdmin,
  onRefresh,
}) {
  const [subTab, setSubTab] = useState('desk'); // desk | qr | walkin | approvals
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('awaiting'); // awaiting | checked_in | no_show | all
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // QR Verification state
  const [qrInput, setQrInput] = useState('');
  const [autoCheckinScan, setAutoCheckinScan] = useState(true);
  const [verifiedPass, setVerifiedPass] = useState(null);
  const [selectedPassModal, setSelectedPassModal] = useState(null);
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const scanningLockRef = useRef(false);

  // Walk-In Form state
  const [walkin, setWalkin] = useState({
    full_name: '',
    family_id: families[0]?.family_id || 'FAM-WALKIN',
    family_name: '',
    age: 34,
    relationship: 'guest',
    extra_adults: 0,
    extra_children: 0,
    dietary_preferences: 'vegetarian',
    wheelchair_required: false,
    is_grandparent: false,
    is_extra_guest: true,
    special_notes: '',
  });
  const [walkinResult, setWalkinResult] = useState(null);
  const [overrideTableId, setOverrideTableId] = useState('');

  const stopCameraScan = () => {
    scanningLockRef.current = false;
    if (scanTimerRef.current) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => {
      if (scanTimerRef.current) {
        window.clearTimeout(scanTimerRef.current);
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (!cameraActive || !videoRef.current || !streamRef.current) return;
    const video = videoRef.current;
    video.srcObject = streamRef.current;
    video.play().catch(() => {});

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const detector = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
    let cancelled = false;
    let frameIndex = 0;

    const playScanChime = () => {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const audio = new AudioCtx();
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, audio.currentTime);
        gain.gain.setValueAtTime(0.08, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.14);
        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start();
        osc.stop(audio.currentTime + 0.15);
      } catch {
        // Audio feedback optional
      }
    };

    const decodeLoop = async () => {
      if (cancelled || !streamRef.current || !videoRef.current) return;
      const vid = videoRef.current;
      if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0 && !scanningLockRef.current) {
        try {
          frameIndex += 1;
          const minDim = Math.min(vid.videoWidth, vid.videoHeight);
          // Alternate focused 76% square crop and full 98% square crop so both close-up mobile and wide laptop webcams lock fast
          const ratio = frameIndex % 2 === 1 ? 0.76 : 0.98;
          const cropSize = Math.floor(minDim * ratio);
          const sx = Math.floor((vid.videoWidth - cropSize) / 2);
          const sy = Math.floor((vid.videoHeight - cropSize) / 2);
          const targetSize = 380;
          if (canvas.width !== targetSize) {
            canvas.width = targetSize;
            canvas.height = targetSize;
          }
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(vid, sx, sy, cropSize, cropSize, 0, 0, targetSize, targetSize);

          let rawValue = null;
          if (detector) {
            try {
              const codes = await detector.detect(canvas);
              if (codes.length > 0 && codes[0].rawValue) {
                rawValue = codes[0].rawValue;
              }
            } catch {
              // Fallback cleanly to jsQR below
            }
          }
          if (!rawValue) {
            const imgData = ctx.getImageData(0, 0, targetSize, targetSize);
            const qr = jsQR(imgData.data, targetSize, targetSize, {
              inversionAttempts: 'attemptBoth',
            });
            if (qr && qr.data) {
              rawValue = qr.data;
            }
          }

          if (rawValue) {
            scanningLockRef.current = true;
            playScanChime();
            stopCameraScan();
            setQrInput(rawValue);
            await handleVerifyQr(rawValue);
            return;
          }
        } catch {
          // continue scanning
        }
      }
      if (!cancelled) {
        scanTimerRef.current = window.setTimeout(decodeLoop, 60);
      }
    };

    scanTimerRef.current = window.setTimeout(decodeLoop, 80);
    return () => {
      cancelled = true;
      if (scanTimerRef.current) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
    };
  }, [cameraActive]); // eslint-disable-line react-hooks/exhaustive-deps

  const tableMap = useMemo(() => new Map(tables.map((t) => [t.table_id, t])), [tables]);

  const filteredGuests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return guests.filter((g) => {
      if (g.rsvp_status === 'cancelled') return false;
      const cs = g.checkin_status || 'not_arrived';
      if (filterMode === 'awaiting' && cs !== 'not_arrived') return false;
      if (filterMode === 'checked_in' && cs !== 'checked_in') return false;
      if (filterMode === 'no_show' && cs !== 'no_show') return false;
      if (q) {
        const famName = getFamilyDisplayName(families, g.family_id);
        const hay = `${g.full_name} ${g.guest_id} ${g.family_id} ${famName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [guests, families, search, filterMode]);

  const matchingFamilies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return families
      .filter((f) => `${f.family_name} ${f.family_id}`.toLowerCase().includes(q))
      .slice(0, 4);
  }, [families, search]);

  const pendingApprovals = useMemo(
    () => capacityRequests.filter((r) => r.status === 'pending_admin_approval'),
    [capacityRequests]
  );

  const handleCheckIn = async (guest, status = 'checked_in', releaseSeat = false) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.checkInGuest({
        guest_id: guest.guest_id,
        checkin_status: status,
        release_seat: releaseSeat,
      });
      setFeedback({
        type: status === 'checked_in' ? 'success' : 'info',
        message:
          status === 'checked_in'
            ? `Checked in ${guest.full_name} -> ${
                res.pass?.table_number
                  ? `Table ${res.pass.table_number} (Seat #${res.pass.seat_number}, ${res.pass.section_name})`
                  : 'Seat Pending'
              }`
            : `Marked ${guest.full_name} as ${status.replace('_', ' ')}.`,
      });
      if (res.pass && status === 'checked_in') {
        setVerifiedPass(res.pass);
      }
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleFamilyCheckIn = async (family) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.checkInGuest({
        mode: 'family',
        family_id: family.family_id,
        checkin_status: 'checked_in',
      });
      setFeedback({
        type: 'success',
        message: `Checked in ${res.updated_count} member(s) of ${family.family_name}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleViewPass = async (guest) => {
    setBusy(true);
    setFeedback(null);
    try {
      const pass = await api.getQrPass({ guest_id: guest.guest_id });
      setSelectedPassModal(pass);
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyQr = async (tokenOverride = null) => {
    const tok = (tokenOverride ?? qrInput).trim();
    if (!tok) {
      setFeedback({ type: 'warning', message: 'Scan or paste a QR pass token first.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.verifyQrPass({ token: tok, auto_checkin: autoCheckinScan });
      setVerifiedPass(res.pass);
      setFeedback({
        type: 'success',
        message: autoCheckinScan
          ? `Verified & checked in ${res.pass.full_name} at Table ${res.pass.table_number || '?'} (Seat #${res.pass.seat_number || '?'}).`
          : `Verified QR Pass for ${res.pass.full_name}.`,
      });
      setQrInput('');
      await onRefresh();
    } catch (err) {
      if (err.details?.pass) {
        setVerifiedPass(err.details.pass);
      }
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateSampleScan = async () => {
    const candidate = guests.find(
      (g) => g.rsvp_status === 'confirmed' && g.checkin_status !== 'checked_in' && g.assigned_table_id
    ) || guests[0];
    if (!candidate) return;
    setBusy(true);
    try {
      const pass = await api.getQrPass({ guest_id: candidate.guest_id });
      setQrInput(pass.qr_token);
      setFeedback({
        type: 'info',
        message: `Loaded sample QR token for ${candidate.full_name}. Click "Verify & Check In" to test!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const startCameraScan = async () => {
    if (cameraActive) {
      stopCameraScan();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setFeedback({
        type: 'warning',
        message: 'Camera access is unavailable in this browser. Use the token input or Load Sample Pass button.',
      });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (track?.applyConstraints) {
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
      streamRef.current = stream;
      scanningLockRef.current = false;
      setCameraActive(true);
    } catch (err) {
      stopCameraScan();
      setFeedback({ type: 'error', message: `Camera access error: ${err.message}` });
    }
  };

  const handleScanImageFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const maxSide = 900;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const qr = jsQR(imgData.data, canvas.width, canvas.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (qr && qr.data) {
          setQrInput(qr.data);
          await handleVerifyQr(qr.data);
        } else {
          setFeedback({
            type: 'warning',
            message: 'No readable QR code found in that image. Upload a clearer seat pass image or PNG.',
          });
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const handleRegisterWalkIn = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setWalkinResult(null);
    try {
      const res = await api.registerWalkIn(walkin);
      setWalkinResult(res);
      if (res.capacity_warning) {
        setFeedback({
          type: 'warning',
          message: `${res.message} Admin approval request ${res.request_id} created.`,
        });
      } else {
        setFeedback({
          type: 'success',
          message: `Walk-in party seated! ${res.assignments?.length || 1} seat(s) assigned without exceeding capacity.`,
        });
        setWalkin((prev) => ({ ...prev, full_name: '', extra_adults: 0, extra_children: 0 }));
      }
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleOverrideDecision = async (req, decision) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.approveCapacityOverride({
        request_id: req.request_id,
        decision,
        table_id: overrideTableId || req.alternative_tables?.[0]?.table_id,
      });
      setFeedback({
        type: 'success',
        message: `Admin override '${decision}' applied cleanly for request ${req.request_id}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-3xl font-bold text-main">
            Real-Time Gate Check-In &amp; Walk-In Desk
          </h3>
          <p className="text-sm text-sub">
            Search families, scan QR passes, prevent duplicate check-ins, and seat unexpected walk-ins safely within table capacity.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 text-xs">
          {[
            ['desk', 'Guest & Family Check-In', UserCheck],
            ['qr', 'QR Scanner & Pass Verify', QrCode],
            ['walkin', 'Walk-In & Extra Guests', UserPlus],
            ['approvals', `Capacity Approvals (${pendingApprovals.length})`, ShieldAlert],
          ].map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 font-semibold transition ${
                subTab === id ? 'btn-gold' : 'btn-outline'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <AlertBanner
          type={feedback.type}
          message={feedback.message}
          onClose={() => setFeedback(null)}
        />
      )}

      {/* TAB 1: Guest & Family Check-In */}
      {subTab === 'desk' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="surface-card p-5 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-card)] pb-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-sub" />
                <input
                  id="checkin-guest-search"
                  name="checkin_guest_search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search guest or family name to check in..."
                  className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-main"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                {[
                  ['awaiting', 'Awaiting'],
                  ['checked_in', 'Checked In'],
                  ['no_show', 'No-Shows'],
                  ['all', 'All Active'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setFilterMode(id)}
                    className={`rounded-lg px-3 py-1.5 font-semibold ${
                      filterMode === id
                        ? 'bg-[var(--accent-gold)] text-[var(--accent-gold-ink)]'
                        : 'bg-[var(--bg-card-alt)] text-sub hover:text-main'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {matchingFamilies.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {matchingFamilies.map((f) => (
                  <button
                    key={f.family_id}
                    type="button"
                    disabled={busy}
                    onClick={() => handleFamilyCheckIn(f)}
                    className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
                  >
                    <Users className="h-3.5 w-3.5 text-accent" />
                    Check In Entire {f.family_name}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3 max-h-[540px] divide-y divide-[var(--border-card)] overflow-y-auto pr-1">
              {filteredGuests.slice(0, 80).map((g) => {
                const tbl = tableMap.get(g.assigned_table_id);
                const cs = g.checkin_status || 'not_arrived';
                return (
                  <div
                    key={g.guest_id}
                    className="flex flex-col justify-between gap-2.5 py-3 text-xs sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-main">{g.full_name}</span>
                        {g.is_walk_in && (
                          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-400">
                            Walk-In
                          </span>
                        )}
                        {g.guest_type === 'child' && (
                          <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-bold text-sky-400">
                            Child
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-sub">
                        {getFamilyDisplayName(families, g.family_id)} ·{' '}
                        {tbl
                          ? `Table ${tbl.table_number} (${tbl.table_name}) · Seat #${g.assigned_seat_number || '?'} · ${tbl.section_name || tbl.location}`
                          : 'Unassigned'}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleViewPass(g)}
                        className="btn-outline inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5"
                      >
                        <QrCode className="h-3.5 w-3.5 text-accent" />
                        QR Pass
                      </button>

                      {cs !== 'checked_in' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCheckIn(g, 'checked_in')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Check In
                        </button>
                      ) : (
                        <span className="rounded-lg bg-emerald-500/20 px-2.5 py-1.5 font-bold text-emerald-400">
                          Checked In
                        </span>
                      )}

                      {cs === 'not_arrived' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCheckIn(g, 'no_show', true)}
                          title="Mark No-Show and release seat for walk-ins"
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600/20 px-2.5 py-1.5 font-semibold text-rose-400 hover:bg-rose-600/30"
                        >
                          <UserX className="h-3.5 w-3.5" />
                          No-Show
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredGuests.length === 0 && (
                <p className="py-10 text-center text-xs text-sub">
                  No guests match this check-in filter.
                </p>
              )}
            </div>
          </div>

          {/* Live Arrival Feed */}
          <div className="surface-panel p-5 space-y-4">
            <h4 className="font-display text-2xl font-bold text-main">Live Gate Activity</h4>
            <div className="space-y-2 max-h-[460px] overflow-y-auto">
              {recentCheckins.length === 0 ? (
                <p className="text-xs text-sub">No check-in events recorded yet.</p>
              ) : (
                recentCheckins.slice(0, 15).map((ev) => (
                  <div key={ev.checkin_id || ev.SK} className="surface-subcard p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-main">{ev.full_name}</span>
                      <span className="rounded-full bg-[var(--badge-soft)] px-2 py-0.5 text-[10px] font-bold uppercase text-accent">
                        {String(ev.action || '').replaceAll('_', ' ')}
                      </span>
                    </div>
                    <p className="mt-0.5 text-sub">
                      {ev.table_id ? `Table ${ev.table_id} · Seat #${ev.seat_number || '?'}` : 'Seat released/pending'} · By {ev.actor}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: QR Scanner */}
      {subTab === 'qr' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="surface-card space-y-4 p-6">
            <div className="flex items-center justify-between">
              <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
                <QrCode className="h-5 w-5 text-accent" />
                Scan or Verify QR Seat Pass
              </h4>
              <button
                type="button"
                onClick={handleSimulateSampleScan}
                disabled={busy}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                Load Sample Pass
              </button>
            </div>

            <p className="text-xs text-sub">
              QR passes carry an HMAC-SHA256 signed opaque token with zero PII in the URL. Duplicate scans are automatically blocked.
            </p>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={startCameraScan}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
              >
                {cameraActive ? (
                  <>
                    <X className="h-4 w-4 text-rose-400" />
                    Stop Camera
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4 text-accent" />
                    Open QR Scanner
                  </>
                )}
              </button>
              <label
                htmlFor="qr-image-upload"
                className="btn-outline inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
              >
                <Upload className="h-4 w-4 text-accent" />
                Scan QR Image
                <input
                  id="qr-image-upload"
                  name="qr_image_upload"
                  type="file"
                  accept="image/*"
                  onChange={handleScanImageFile}
                  className="hidden"
                />
              </label>
              <label
                htmlFor="qr-auto-checkin"
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-card)] bg-[var(--bg-card-alt)] px-3 py-2 text-xs"
              >
                <input
                  id="qr-auto-checkin"
                  name="qr_auto_checkin"
                  type="checkbox"
                  checked={autoCheckinScan}
                  onChange={(e) => setAutoCheckinScan(e.target.checked)}
                  className="accent-[var(--accent-gold)]"
                />
                <span>Check in immediately on scan</span>
              </label>
            </div>

            {cameraActive && (
              <div className="relative mx-auto aspect-square w-full max-w-[260px] overflow-hidden rounded-2xl border-2 border-[var(--accent-gold)] bg-black shadow-2xl">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="h-full w-full object-cover"
                />
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative h-[78%] w-[78%] rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.5)]">
                    <span className="absolute -left-0.5 -top-0.5 h-6 w-6 rounded-tl-xl border-l-4 border-t-4 border-amber-400" />
                    <span className="absolute -right-0.5 -top-0.5 h-6 w-6 rounded-tr-xl border-r-4 border-t-4 border-amber-400" />
                    <span className="absolute -bottom-0.5 -left-0.5 h-6 w-6 rounded-bl-xl border-b-4 border-l-4 border-amber-400" />
                    <span className="absolute -bottom-0.5 -right-0.5 h-6 w-6 rounded-br-xl border-b-4 border-r-4 border-amber-400" />
                  </div>
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-2 text-center">
                  <span className="rounded-full bg-black/75 px-3 py-0.5 text-[10px] font-semibold text-amber-300">
                    Align QR code inside box
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label htmlFor="qr-token-input" className="text-xs font-bold uppercase text-accent">
                Scanned / Pasted QR Token
              </label>
              <textarea
                id="qr-token-input"
                name="qr_token_input"
                rows={2}
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder="SSS2.... or SSS1...."
                className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] p-3 font-mono text-xs text-main"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => handleVerifyQr()}
                className="btn-gold inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                {autoCheckinScan ? 'Verify Pass & Check In' : 'Verify Pass Only'}
              </button>
            </div>
          </div>

          <div>
            {verifiedPass ? (
              <QrPassCard passData={verifiedPass} />
            ) : (
              <div className="surface-panel flex h-full min-h-[260px] flex-col items-center justify-center p-8 text-center">
                <QrCode className="h-12 w-12 text-accent opacity-60" />
                <p className="mt-3 font-display text-2xl font-bold text-main">
                  Ready to Scan Digital Pass
                </p>
                <p className="mt-1 max-w-sm text-xs text-sub">
                  Verified guest details, table number, seat number, section name, and check-in status appear here immediately.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Walk-Ins & Extra Family Members */}
      {subTab === 'walkin' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form onSubmit={handleRegisterWalkIn} className="surface-card space-y-4 p-6 text-xs">
            <h4 className="flex items-center gap-2 font-display text-2xl font-bold text-main">
              <UserPlus className="h-5 w-5 text-accent" />
              Register Walk-In or Extra Family Guests
            </h4>
            <p className="text-sub">
              The solver checks real-time table capacity and hard constraints before assigning seats. Capacity is never exceeded silently.
            </p>

            <div>
              <label htmlFor="walkin-full-name" className="font-semibold text-accent">Primary Arrival Full Name</label>
              <input
                id="walkin-full-name"
                name="walkin_full_name"
                required
                value={walkin.full_name}
                onChange={(e) => setWalkin({ ...walkin, full_name: e.target.value })}
                placeholder="e.g. Siddharth Kapoor"
                className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="walkin-family" className="font-semibold text-accent">Family Group</label>
                <select
                  id="walkin-family"
                  name="walkin_family_id"
                  value={walkin.family_id}
                  onChange={(e) => setWalkin({ ...walkin, family_id: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                >
                  <option value="FAM-WALKIN">New Walk-In Group</option>
                  {families.map((f) => (
                    <option key={f.family_id} value={f.family_id}>
                      {f.family_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="walkin-age" className="font-semibold text-accent">Primary Age</label>
                <input
                  id="walkin-age"
                  name="walkin_age"
                  type="number"
                  min={1}
                  max={120}
                  value={walkin.age}
                  onChange={(e) => setWalkin({ ...walkin, age: Number(e.target.value) })}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                />
              </div>
              <div>
                <label htmlFor="walkin-extra-adults" className="font-semibold text-accent">Extra Accompanying Adults</label>
                <input
                  id="walkin-extra-adults"
                  name="walkin_extra_adults"
                  type="number"
                  min={0}
                  max={10}
                  value={walkin.extra_adults}
                  onChange={(e) => setWalkin({ ...walkin, extra_adults: Number(e.target.value) })}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                />
              </div>
              <div>
                <label htmlFor="walkin-extra-children" className="font-semibold text-accent">Extra Children (With Guardian)</label>
                <input
                  id="walkin-extra-children"
                  name="walkin_extra_children"
                  type="number"
                  min={0}
                  max={10}
                  value={walkin.extra_children}
                  onChange={(e) => setWalkin({ ...walkin, extra_children: Number(e.target.value) })}
                  className="mt-1 w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                />
              </div>
            </div>

            <div className="surface-subcard flex flex-wrap gap-4 p-3">
              <label htmlFor="walkin-wheelchair" className="flex cursor-pointer items-center gap-2">
                <input
                  id="walkin-wheelchair"
                  name="walkin_wheelchair"
                  type="checkbox"
                  checked={walkin.wheelchair_required}
                  onChange={(e) => setWalkin({ ...walkin, wheelchair_required: e.target.checked })}
                  className="accent-[var(--accent-gold)]"
                />
                <span>Wheelchair Accessible Needed</span>
              </label>
              <label htmlFor="walkin-grandparent" className="flex cursor-pointer items-center gap-2">
                <input
                  id="walkin-grandparent"
                  name="walkin_grandparent"
                  type="checkbox"
                  checked={walkin.is_grandparent}
                  onChange={(e) => setWalkin({ ...walkin, is_grandparent: e.target.checked })}
                  className="accent-[var(--accent-gold)]"
                />
                <span>Senior / Grandparent (Warm Zone)</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="btn-gold inline-flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-xs"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
              Check Capacity &amp; Seat Walk-In Party
            </button>
          </form>

          <div className="space-y-4">
            {walkinResult?.capacity_warning && (
              <div className="rounded-2xl border border-amber-500/50 bg-amber-500/10 p-5 text-xs">
                <p className="flex items-center gap-2 text-sm font-bold text-amber-400">
                  <AlertTriangle className="h-4 w-4" />
                  Capacity Warning — Admin Approval Needed
                </p>
                <p className="mt-2 text-main">{walkinResult.message}</p>
                <p className="mt-2 font-semibold text-accent">
                  Suggested Alternative Tables &amp; Reclaimable No-Shows:
                </p>
                <div className="mt-2 space-y-1.5">
                  {(walkinResult.alternative_tables || []).map((alt) => (
                    <div key={alt.table_id} className="surface-subcard flex justify-between p-2">
                      <span>
                        {alt.table_name} ({alt.section_name})
                      </span>
                      <span className="font-semibold text-accent">
                        {alt.free_seats} free · {alt.no_show_count} no-show(s)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {walkinResult?.passes?.length > 0 && (
              <div className="space-y-3">
                {walkinResult.passes.map((p) => (
                  <QrPassCard key={p.guest_id} passData={p} compact />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Admin Capacity Approvals */}
      {subTab === 'approvals' && (
        <div className="space-y-4">
          {capacityRequests.length === 0 ? (
            <div className="surface-card p-8 text-center text-sm text-sub">
              No walk-in capacity overflow requests at the moment.
            </div>
          ) : (
            capacityRequests.map((req) => (
              <div key={req.request_id} className="surface-card space-y-3 p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-accent">{req.request_id}</span>
                    <span className="ml-2 text-sm font-bold text-main">
                      Party of {req.party_size} ({req.family_id})
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-bold uppercase ${
                      req.status === 'pending_admin_approval'
                        ? 'bg-amber-500/20 text-amber-400'
                        : req.status === 'approved'
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : 'bg-rose-500/20 text-rose-400'
                    }`}
                  >
                    {String(req.status).replaceAll('_', ' ')}
                  </span>
                </div>

                <p className="text-main">{req.capacity_warning}</p>

                {req.status === 'pending_admin_approval' && isAdmin && (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <select
                      id={`override-table-${req.request_id}`}
                      name="override_table_id"
                      value={overrideTableId || req.alternative_tables?.[0]?.table_id || tables[0]?.table_id || ''}
                      onChange={(e) => setOverrideTableId(e.target.value)}
                      className="rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] px-3 py-2 text-main"
                    >
                      {tables.map((t) => (
                        <option key={t.table_id} value={t.table_id}>
                          {t.table_name} (Cap {t.capacity})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOverrideDecision(req, 'approve_expand_table')}
                      className="btn-gold rounded-xl px-3.5 py-2"
                    >
                      Approve + Add Chairs to Table
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOverrideDecision(req, 'approve_new_table')}
                      className="btn-outline rounded-xl px-3.5 py-2"
                    >
                      Approve New Overflow Table
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOverrideDecision(req, 'reclaim_no_shows')}
                      className="btn-outline rounded-xl px-3.5 py-2"
                    >
                      Reclaim No-Show Seats
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOverrideDecision(req, 'reject')}
                      className="rounded-xl bg-rose-600/20 px-3.5 py-2 font-bold text-rose-400"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      <Modal
        open={Boolean(selectedPassModal)}
        title="Guest Digital Seat Pass"
        onClose={() => setSelectedPassModal(null)}
        maxWidth="max-w-2xl"
      >
        <QrPassCard passData={selectedPassModal} />
      </Modal>
    </div>
  );
}

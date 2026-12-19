import React, { useEffect, useState } from 'react';
import {
  Accessibility,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Flame,
  Loader2,
  MapPin,
  Phone,
  Send,
  Sparkles,
  Ticket,
} from 'lucide-react';
import { api } from '../services/api';

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text || '').split(/\s+/);
  let line = '';
  let currY = y;
  for (let i = 0; i < words.length; i += 1) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      ctx.fillText(line, x, currY);
      line = words[i];
      currY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) ctx.fillText(line, x, currY);
}

async function generateSeatPassPngBlob(passData) {
  const W = 1080;
  const H = 1520;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Background gradient: Midnight Royal Navy
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#070b14');
  bg.addColorStop(0.5, '#0f172a');
  bg.addColorStop(1, '#11192e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Outer luxury double gold frame
  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 4;
  drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 36);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(245, 196, 81, 0.35)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 54, 54, W - 108, H - 108, 28);
  ctx.stroke();

  // Header badge
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f5c451';
  ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
  ctx.fillText('SHAADI SEATING SOLVER  ·  DIGITAL SEAT PASS', W / 2, 118);

  // Event Name & Venue
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 42px Georgia, serif';
  ctx.fillText(passData.event_name || 'Royal Wedding Celebration', W / 2, 178);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '24px system-ui, -apple-system, sans-serif';
  const venueLine = [passData.venue_name || 'Grand Ballroom', passData.event_date || '']
    .filter(Boolean)
    .join('  •  ');
  ctx.fillText(venueLine, W / 2, 222);

  // Gold divider
  ctx.strokeStyle = 'rgba(245, 196, 81, 0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(120, 256);
  ctx.lineTo(W - 120, 256);
  ctx.stroke();

  // Guest Name & Family
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 54px Georgia, serif';
  ctx.fillText(passData.full_name || 'Honored Guest', W / 2, 330);

  ctx.fillStyle = '#f5c451';
  ctx.font = '600 28px system-ui, -apple-system, sans-serif';
  const famLine = `${passData.family_name || passData.family_id || 'Wedding Family'}  ·  ${
    String(passData.guest_type || 'Adult').toUpperCase()
  }`;
  ctx.fillText(famLine, W / 2, 378);

  // Crisp White QR Container (with quiet-zone)
  const qrBoxSize = 520;
  const qrBoxX = (W - qrBoxSize) / 2;
  const qrBoxY = 420;
  ctx.fillStyle = '#ffffff';
  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize + 54, 28);
  ctx.fill();

  if (passData.qr_svg_data_uri) {
    try {
      const qrImg = await loadImage(passData.qr_svg_data_uri);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(qrImg, qrBoxX + 36, qrBoxY + 26, qrBoxSize - 72, qrBoxSize - 72);
      ctx.imageSmoothingEnabled = true;
    } catch {
      // Fallback text if SVG fails
    }
  }

  ctx.fillStyle = '#475569';
  ctx.font = 'bold 22px monospace';
  ctx.fillText(`PASS #${passData.pass_id || passData.guest_id}`, W / 2, qrBoxY + qrBoxSize + 24);

  // Seating Cards (Table + Seat + Section)
  const hasSeat = Boolean(passData.table_number || passData.table_id);
  const cardY = 1034;
  const cardW = 440;
  const cardH = 165;

  // Left card: Table
  ctx.fillStyle = '#152038';
  ctx.strokeStyle = 'rgba(245, 196, 81, 0.45)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 84, cardY, cardW, cardH, 22);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText('ASSIGNED TABLE', 114, cardY + 46);
  ctx.fillStyle = '#f5c451';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText(hasSeat ? `Table ${passData.table_number}` : 'Pending', 114, cardY + 102);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '22px system-ui, sans-serif';
  ctx.fillText(passData.table_name || 'Main Hall Table', 114, cardY + 140);

  // Right card: Seat
  drawRoundedRect(ctx, W - 84 - cardW, cardY, cardW, cardH, 22);
  ctx.fillStyle = '#152038';
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText('SEAT NUMBER', W - 84 - cardW + 30, cardY + 46);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText(
    passData.seat_number ? `Seat #${passData.seat_number}` : 'Assigning',
    W - 84 - cardW + 30,
    cardY + 102
  );
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '22px system-ui, sans-serif';
  ctx.fillText(`Meal: ${String(passData.dietary_preferences || 'Vegetarian').replace('_', ' ')}`, W - 84 - cardW + 30, cardY + 140);

  // Section & Location Full Bar
  const secY = 1226;
  drawRoundedRect(ctx, 84, secY, W - 168, 132, 22);
  ctx.fillStyle = '#152038';
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText('HALL SECTION & SEATING ZONE', 114, secY + 44);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText(passData.section_name || 'Grand Durbar Hall', 114, secY + 92);

  const badges = [];
  if (passData.is_grandparent) badges.push('Warm Zone');
  if (passData.wheelchair_required) badges.push('Wheelchair Accessible');
  if (badges.length > 0) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#34d399';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.fillText(badges.join('  ·  '), W - 114, secY + 90);
  }

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '22px system-ui, sans-serif';
  wrapText(
    ctx,
    'Please present this QR Seat Pass at the Wedding Welcome Desk for instant contactless check-in.',
    W / 2,
    1418,
    W - 180,
    30
  );

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not generate PNG seat pass'));
    }, 'image/png');
  });
}

export function QrPassCard({ passData, compact = false, publicView = false }) {
  const [copied, setCopied] = useState(false);
  const [phoneInput, setPhoneInput] = useState(passData?.guest_phone || '');
  const [busyDownload, setBusyDownload] = useState(false);
  const [busySend, setBusySend] = useState(false);
  const [shareNote, setShareNote] = useState('');

  useEffect(() => {
    setPhoneInput(passData?.guest_phone || '');
    setShareNote('');
  }, [passData?.guest_id, passData?.guest_phone]);

  if (!passData) return null;

  const isCheckedIn = passData.checkin_status === 'checked_in';
  const hasSeat = Boolean(passData.table_number || passData.table_id);
  const safeFileSlug = String(passData.full_name || passData.guest_id || 'guest')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const pngFilename = `shaadi-seat-pass-${safeFileSlug}.png`;

  const handleCopyToken = async () => {
    if (!passData.qr_token) return;
    try {
      await navigator.clipboard.writeText(passData.qr_token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const triggerPngDownload = async () => {
    const blob = await generateSeatPassPngBlob(passData);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = pngFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    return blob;
  };

  const handleDownloadPass = async () => {
    setBusyDownload(true);
    setShareNote('');
    try {
      await triggerPngDownload();
      setShareNote(`Saved full PNG pass card (${pngFilename}) with table, seat & section details.`);
    } catch {
      setShareNote('Could not generate PNG card in this browser.');
    } finally {
      setBusyDownload(false);
    }
  };

  const normalizedPhoneDigits = phoneInput.replace(/[^\d]/g, '');

  const buildWhatsappMessage = () => {
    const passUrl =
      passData.qr_token && typeof window !== 'undefined'
        ? `${window.location.origin}/?pass=${encodeURIComponent(passData.qr_token)}`
        : '';
    return (
      `Namaste ${passData.full_name} ji!\n\n` +
      `Here are your seating details for *${passData.event_name || 'the wedding'}*` +
      `${passData.venue_name ? ` at *${passData.venue_name}*` : ''}` +
      `${passData.event_date ? ` (${passData.event_date})` : ''}:\n` +
      `• *Table:* ${hasSeat ? `Table ${passData.table_number} (${passData.table_name})` : 'Pending'}\n` +
      `• *Seat:* ${passData.seat_number ? `Seat #${passData.seat_number}` : 'TBD'}\n` +
      `• *Section / Area:* ${passData.section_name || 'Main Hall'}\n` +
      `• *Dietary:* ${String(passData.dietary_preferences || 'Vegetarian').replace('_', ' ')}\n` +
      `• *Pass ID:* #${passData.pass_id || passData.guest_id}\n` +
      `${passUrl ? `\n• *Open Your QR Code Pass (1-Tap):*\n${passUrl}\n` : ''}` +
      `${passData.qr_token ? `\n• *QR Pass Token:*\n${passData.qr_token}\n` : ''}` +
      `\nTap the link above to view your digital QR code pass at the check-in desk.`
    );
  };

  const copyBlobToClipboard = async (blob) => {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard?.write &&
      typeof window !== 'undefined' &&
      typeof window.ClipboardItem !== 'undefined'
    ) {
      try {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const handleDownloadAndSendWhatsApp = async () => {
    setBusySend(true);
    setShareNote('');
    try {
      if (phoneInput.trim() && phoneInput.trim() !== (passData.guest_phone || '').trim()) {
        api.updateGuest(passData.guest_id, { phone: phoneInput.trim() }).catch(() => {});
      }

      const blob = await triggerPngDownload();
      const copiedImg = await copyBlobToClipboard(blob);
      const message = buildWhatsappMessage();
      const file = new File([blob], pngFilename, { type: 'image/png' });

      // Prefer native Web Share API with PNG pass attached (works cleanly on mobile Chrome/Safari)
      if (
        !normalizedPhoneDigits &&
        typeof navigator !== 'undefined' &&
        navigator.canShare &&
        navigator.canShare({ files: [file] })
      ) {
        try {
          await navigator.share({
            title: `${passData.full_name} — Wedding Seat Pass`,
            text: message,
            files: [file],
          });
          setShareNote('PNG Seat Pass shared! Select WhatsApp & tap Send.');
          return;
        } catch {
          // Fall through to WhatsApp deep link
        }
      }

      const encoded = encodeURIComponent(message);
      const waUrl = normalizedPhoneDigits
        ? `https://wa.me/${normalizedPhoneDigits}?text=${encoded}`
        : `https://wa.me/?text=${encoded}`;
      window.open(waUrl, '_blank', 'noopener,noreferrer');
      setShareNote(
        copiedImg
          ? `QR Pass PNG downloaded & copied! WhatsApp chat me Cmd+V (Paste) dabao QR code attach karne ke liye${
              normalizedPhoneDigits ? ` (+${normalizedPhoneDigits})` : ''
            }.`
          : normalizedPhoneDigits
            ? `Downloaded ${pngFilename} & opened WhatsApp for +${normalizedPhoneDigits} — attach the downloaded QR pass image & hit Send!`
            : `Downloaded ${pngFilename} & opened WhatsApp — select contact, attach the downloaded QR pass image & hit Send.`
      );
    } finally {
      setBusySend(false);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-gradient-to-br from-[var(--bg-card)] via-[var(--bg-card)] to-[var(--badge-soft)] p-5 shadow-xl">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-card)] pb-3.5">
        <div>
          <p className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-accent">
            <Sparkles className="h-3 w-3" />
            Digital Seat Pass
          </p>
          <h4 className="mt-1 font-display text-2xl font-bold text-main">
            {passData.full_name}
          </h4>
          <p className="text-xs text-sub">
            {passData.family_name || passData.family_id} ·{' '}
            <span className="capitalize">{passData.guest_type || 'adult'}</span>
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
            isCheckedIn
              ? 'bg-emerald-500/20 text-emerald-400'
              : 'bg-[var(--badge-soft)] text-accent'
          }`}
        >
          {isCheckedIn ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Ticket className="h-3.5 w-3.5" />}
          {isCheckedIn ? 'Checked In' : 'Verified Pass'}
        </span>
      </div>

      <div className={`mt-4 grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-3 items-center'}`}>
        {/* Crisp QR Code */}
        <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-white p-3.5">
          {passData.qr_svg_data_uri ? (
            <img
              src={passData.qr_svg_data_uri}
              alt={`QR seat pass for ${passData.full_name}`}
              className="h-40 w-40 object-contain"
            />
          ) : (
            <div className="flex h-40 w-40 items-center justify-center text-xs text-slate-500">
              QR Pending
            </div>
          )}
          <span className="mt-1.5 font-mono text-[10px] font-semibold tracking-wider text-slate-700">
            PASS #{passData.pass_id || passData.guest_id}
          </span>
        </div>

        {/* Assignment details */}
        <div className={`space-y-2.5 ${compact ? '' : 'sm:col-span-2'}`}>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="surface-subcard p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-sub">Table</p>
              <p className="mt-0.5 text-base font-bold text-accent">
                {hasSeat ? `Table ${passData.table_number}` : 'Pending'}
              </p>
              <p className="truncate text-[11px] text-sub">{passData.table_name}</p>
            </div>
            <div className="surface-subcard p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-sub">Seat Number</p>
              <p className="mt-0.5 text-base font-bold text-main">
                {passData.seat_number ? `Seat #${passData.seat_number}` : 'Assigning'}
              </p>
              <p className="truncate text-[11px] text-sub capitalize">
                {String(passData.dietary_preferences || 'vegetarian').replace('_', ' ')}
              </p>
            </div>
          </div>

          <div className="surface-subcard flex items-center justify-between gap-2 p-3 text-xs">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0 text-accent" />
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-sub">Section</p>
                <p className="font-semibold text-main">{passData.section_name || 'Main Hall'}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {passData.is_grandparent && (
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-400">
                  <Flame className="h-3 w-3" /> Warm
                </span>
              )}
              {passData.wheelchair_required && (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                  <Accessibility className="h-3 w-3" /> Accessible
                </span>
              )}
            </div>
          </div>

          {/* Guest Phone for Direct WhatsApp */}
          {!publicView && (
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Phone className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sub" />
                <input
                  id={`pass-phone-${passData.guest_id || 'guest'}`}
                  name="guest_whatsapp_phone"
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="Guest WhatsApp # (e.g. 919876543210)"
                  aria-label="Guest WhatsApp phone number"
                  className="w-full rounded-xl border border-[var(--border-card)] bg-[var(--bg-input)] py-1.5 pl-8 pr-3 text-xs text-main placeholder:text-sub"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-0.5 text-xs">
            <button
              type="button"
              disabled={busyDownload}
              onClick={handleDownloadPass}
              className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5"
            >
              {busyDownload ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
              ) : (
                <Download className="h-3.5 w-3.5 text-accent" />
              )}
              Download Pass (PNG)
            </button>
            {!publicView && (
              <button
                type="button"
                disabled={busySend}
                onClick={handleDownloadAndSendWhatsApp}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {busySend ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Download &amp; Send WhatsApp
              </button>
            )}
            {passData.qr_token && (
              <button
                type="button"
                onClick={handleCopyToken}
                className="btn-outline inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-accent" />}
                {copied ? 'Copied' : 'Copy Token'}
              </button>
            )}
          </div>

          {shareNote && (
            <p className="text-[11px] font-medium text-emerald-400">{shareNote}</p>
          )}
        </div>
      </div>
    </div>
  );
}

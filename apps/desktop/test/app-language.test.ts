import { DEFAULT_APP_FONT, readAppFont } from '../src/renderer/src/appearance-font';
import { ExportDialog } from '../src/renderer/src/components/ExportDialog';
import { ContextMenuItem } from '../src/renderer/src/components/ContextMenuItem';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';
import { readAppLanguage, useAppLanguage } from '../src/renderer/src/app-language';
import { LocalAiSettings } from '../src/renderer/src/components/LocalAi';
import { AppLanguageMenu } from '../src/renderer/src/components/LanguageMenu';
import { ReleaseNotesDialog } from '../src/renderer/src/components/ReleaseNotesDialog';
import { SettingsDialog } from '../src/renderer/src/components/SettingsDialog';
import { appMessages, formatAppMessage, formatAppNotice, localizeUiText } from '../src/shared/ui-labels';

import { FeedbackDialog } from '../src/renderer/src/components/FeedbackDialog';
import { ObjectSearch } from '../src/renderer/src/components/ObjectSearch';
import { ShortcutSettings } from '../src/renderer/src/components/ShortcutSettings';

const storage = vi.hoisted(() => {
  const values = new Map([
    ['earthql.appLanguage', 'th'],
    ['earthql.localAi.responseLanguage', 'en'],
  ]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  vi.stubGlobal('localStorage', storage);
  return storage;
});

vi.mock('../src/renderer/src/api', () => ({
  api: {}, uid: () => 'fixture-id', errorInfo: vi.fn(), onMenuCommand: () => () => undefined,
}));

afterAll(() => vi.unstubAllGlobals());

it('translates alert text, actions, and dynamic notifications without changing technical details', () => {
  expect(localizeUiText('th', 'Wait for the current operation to finish.')).toBe('รอให้การทำงานที่กำลังดำเนินอยู่เสร็จ');
  expect(localizeUiText('th', 'Restart and Install')).toBe('เริ่มแอปใหม่และติดตั้ง');
  expect(localizeUiText('th', 'Reconnected to Demand: Local.')).toBe('เชื่อมต่อ Demand: Local ใหม่แล้ว');
  expect(localizeUiText('th', 'ER_BAD_FIELD_ERROR')).toBe('ER_BAD_FIELD_ERROR');
  expect(localizeUiText('en', 'Reconnected to Demand: Local.')).toBe('Reconnected to Demand: Local.');
});

it('reads the app preference independently and carries forward the previous release-note language', () => {
  const from = (values: Record<string, string>) => readAppLanguage({ getItem: (key) => values[key] ?? null });
  expect(from({ 'earthql.localAi.responseLanguage': 'th' })).toBe('en');
  expect(from({ 'earthql.releaseNotesLanguage': 'th' })).toBe('th');
  expect(from({ 'earthql.appLanguage': 'en', 'earthql.releaseNotesLanguage': 'th' })).toBe('en');
});

it('shows app language under General and keeps it separate from AI response preferences', () => {
  const settings = renderToStaticMarkup(createElement(SettingsDialog, { onClose: vi.fn() }));
  expect(settings).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>ทั่วไป<\/button>/);
  expect(settings).not.toMatch(/role="tab"[^>]*>ภาษา<\/button>/);
  expect(settings).toContain('เลือกภาษาสำหรับคำอธิบาย');
  expect(settings).toMatch(/<input[^>]*type="radio"[^>]*checked=""[^>]*value="th"/);
  const menu = renderToStaticMarkup(createElement(AppLanguageMenu));
  expect(menu).toContain('aria-label="ภาษาของแอป · TH (ไทย)"');
  expect(menu).toContain('aria-haspopup="menu" aria-expanded="false"><svg');
  expect(menu).toContain('</svg><span>TH</span></button>');
  const localAi = renderToStaticMarkup(createElement(LocalAiSettings));
  expect(localAi).toContain('หน่วยความจำนี้ใช้ร่วมกันระหว่าง CPU และ GPU');
  expect(localAi).toContain('เหมาะกับคำสั่ง SQL สั้น ๆ');
  expect(localAi).toContain('ดาวน์โหลดทั้งหมด');
  expect(localAi).toContain('<legend>ภาษาคำตอบ</legend>');
  expect(localAi).toMatch(/<input[^>]*type="radio"[^>]*checked=""[^>]*value="en"/);
});

it('renders release notes, headings, and actions in the app language', () => {
  const notes = renderToStaticMarkup(createElement(ReleaseNotesDialog, { version: '0.4.1', onClose: vi.fn() }));
  expect(notes).toContain('มีอะไรใหม่ใน EarthQL 0.4.1');
  expect(notes).toContain('จัดกลุ่มการเชื่อมต่อในแถบด้านข้าง');
  expect(notes).toContain('บันทึกและเปิด Workspaces');
  expect(notes).toContain('>ไฮไลต์<');
  expect(notes).toContain('>ดำเนินการต่อ<');
  expect(notes).not.toContain('Group connections in the Workspace sidebar');
});

it('renders the reported settings, search, feedback, and shortcut labels in Thai', () => {
  const onClose = vi.fn();
  const settings = renderToStaticMarkup(createElement(SettingsDialog, { onClose }));
  expect(settings).toContain('เมื่อเปิดแอป');
  expect(settings).toContain('จำนวนแถวสูงสุดเริ่มต้นสำหรับแท็บ SQL ใหม่');
  expect(settings).toContain('ส่งออกเบื้องหลังเสมอ');

  const search = renderToStaticMarkup(createElement(ObjectSearch, { profileId: 'fixture', onClose }));
  expect(search).toContain('ค้นหาในฐานข้อมูล');
  expect(search).toContain('ตารางและวิว');

  const feedback = renderToStaticMarkup(createElement(FeedbackDialog, { screenshot: 'data:image/png;base64,AA==', onClose }));
  expect(feedback).toContain('เล่าให้เราฟังได้เลย');
  expect(feedback).toContain('รายละเอียด (ไม่บังคับ)');
  expect(feedback).toContain('ปิดบังบางส่วนของภาพ');

  const shortcuts = renderToStaticMarkup(createElement(ShortcutSettings, { overrides: {}, onChange: vi.fn() }));
  expect(shortcuts).toContain('จัดรูปแบบ SQL');
  expect(shortcuts).toContain('จัดรูปแบบ SQL ทั้งหมดในแท็บ');

  expect(localizeUiText('th', 'Confirm all (9)')).toBe('ยืนยันทั้งหมด (9)');
  expect(localizeUiText('th', 'Open SQL Query')).toBe('เปิดแท็บ SQL');
  expect(localizeUiText('th', 'Show other databases')).toBe('แสดงฐานข้อมูลอื่น');
});

it('localizes context menu labels and CSV export options with row counts', () => {
  const menu = renderToStaticMarkup(createElement(ContextMenuItem, {
    icon: 'delete', label: 'Delete 1 Row', onClick: vi.fn(),
  }));
  expect(menu).toContain('ลบ 1 แถว');

  const csv = renderToStaticMarkup(createElement(ExportDialog, {
    name: 'cip_actual',
    onClose: vi.fn(),
    options: [{
      id: 'page',
      label: 'Current page (1,000 rows)',
      scope: { kind: 'loaded', columns: [], rows: [] },
    }],
  }));
  expect(csv).toContain('ส่งออก CSV');
  expect(csv).toContain('หน้าปัจจุบัน (1,000 แถว)');
  expect(csv).toContain('เลือกไฟล์แล้วส่งออก…');
  expect(localizeUiText('en', 'Delete 1 Row')).toBe('Delete 1 Row');
});

it('localizes runtime feedback while retaining database diagnostics', () => {
  for (const [label, expected] of [
    ['default', 'ค่าเริ่มต้น'],
    ['system', 'ระบบ'],
    ['auto', 'อัตโนมัติ'],
    ['1,000 rows', '1,000 แถว'],
    ['12 rows loaded', 'โหลดแล้ว 12 แถว'],
    ['All rows (1) — the complete result is loaded', 'ทุกแถว (1 แถว) · โหลดผลลัพธ์ครบแล้ว'],
    ['Run current statement', 'รันคำสั่งปัจจุบัน'],
    ['Check that the named column exists in the referenced table and that its alias is in scope.', 'ตรวจสอบว่าคอลัมน์นี้อยู่ในตารางที่อ้างถึง และชื่อแทนของตารางใช้ได้ในส่วนนี้ของคำสั่ง'],
    ['Result copied to clipboard.', 'คัดลอกผลลัพธ์แล้ว'],
    ['Downloading 42%', 'กำลังดาวน์โหลด 42%'],
    ['Could not format this SQL: Unexpected token SELECT', 'จัดรูปแบบ SQL นี้ไม่ได้ · Unexpected token SELECT'],
    ["Unknown column 'customer_code' in 'field list'", "Unknown column 'customer_code' in 'field list'"],
  ]) {
    expect(localizeUiText('th', label)).toBe(expected);
    expect(localizeUiText('en', label)).toBe(label);
  }
});

it('shares keyed messages and preserves interpolation across languages', () => {
  const placeholders = (source: string) => [...new Set(
    Array.from(source.matchAll(/\{(\w+)\}/g), (match) => match[1]),
  )].sort();
  for (const [id, messages] of Object.entries(appMessages)) {
    expect(messages.en.trim(), id).not.toBe('');
    expect(messages.th.trim(), id).not.toBe('');
    expect(placeholders(messages.en), id).toEqual(placeholders(messages.th));
  }
  expect(formatAppMessage('en', 'connection.confirmAction', { action: 'Run SQL', name: 'Demand: Local' }))
    .toBe('Run SQL on Demand: Local?');
  expect(formatAppMessage('th', 'sql.rows.loaded', { count: 12 })).toBe('โหลดแล้ว 12 แถว');
  const notice = { id: 'notification.exportComplete', values: { count: '1,000' } } as const;
  expect(formatAppNotice('en', notice)).toBe('Export completed · 1,000 rows');
  expect(formatAppNotice('th', notice)).toBe('ส่งออกเสร็จแล้ว · 1,000 แถว');
  expect(formatAppNotice('th', 'ER_BAD_FIELD_ERROR')).toBe('ER_BAD_FIELD_ERROR');
});

it('reads font preferences and exposes translated controls with the existing defaults', () => {
  expect(readAppFont(null)).toEqual(DEFAULT_APP_FONT);
  expect(readAppFont('invalid')).toEqual(DEFAULT_APP_FONT);
  expect(readAppFont('{"size":16,"family":"tahoma"}')).toEqual({ size: 16, family: 'tahoma', weight: 400 });
  expect(readAppFont('{"size":999,"family":"unknown"}')).toEqual(DEFAULT_APP_FONT);
  expect(readAppFont('{"size":14,"family":"unknown"}')).toEqual({ size: 14, family: 'system', weight: 400 });

  const settings = renderToStaticMarkup(createElement(SettingsDialog, { onClose: vi.fn() }));
  expect(settings).toContain('แบบอักษร');
  expect(settings).toContain('ขนาดตัวอักษร');
  expect(settings).toContain('<option value="system" selected="">แบบอักษรระบบ</option>');
  expect(settings).toContain('<option value="13" selected="">13 px</option>');
  expect(settings).toContain('น้ำหนักตัวอักษร');
  expect(settings).toContain('<option value="400" selected="">ปกติ (400)</option>');
  expect(readAppFont('{"size":14,"family":"custom","customFamily":"Noto Sans Thai","weight":600}'))
    .toEqual({ size: 14, family: 'custom', customFamily: 'Noto Sans Thai', weight: 600 });
  expect(readAppFont('{"weight":900}')).toEqual(DEFAULT_APP_FONT);
});

it('persists a new app language without writing the AI response preference', () => {
  useAppLanguage.getState().select('en');
  expect(useAppLanguage.getState().language).toBe('en');
  expect(storage.getItem('earthql.appLanguage')).toBe('en');
  expect(storage.getItem('earthql.localAi.responseLanguage')).toBe('en');
});

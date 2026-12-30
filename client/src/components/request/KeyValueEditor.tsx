import { useState, useEffect, useRef, useId } from 'react';
import type { KeyValueItem } from '../../store/requestStore';
import { Trash2 } from 'lucide-react';
import { VariableInput } from '../common/VariableInput';
import { FileCell, useCanEditFiles, savedFileCount, formatFileSize } from './FileField';
import { attachFile } from '../../store/fileStore';
import { parseBulkRows } from '../../utils/requestPayload';
import type { RequestBody } from '../../store/requestStore';

// Offered while a header name is typed; any other name can be typed too.
const HEADER_NAMES = [
  'Accept', 'Accept-Charset', 'Accept-Encoding', 'Accept-Language', 'Access-Control-Request-Headers', 'Access-Control-Request-Method',
  'Authorization', 'Cache-Control', 'Connection', 'Content-Disposition', 'Content-Encoding', 'Content-Language', 'Content-Length',
  'Content-Type', 'Cookie', 'Date', 'Expect', 'Forwarded', 'Host', 'If-Match', 'If-Modified-Since', 'If-None-Match',
  'If-Unmodified-Since', 'Origin', 'Pragma', 'Prefer', 'Range', 'Referer', 'SOAPAction', 'Upgrade', 'User-Agent', 'X-API-Key',
  'X-Correlation-ID', 'X-CSRF-Token', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Request-ID', 'X-Requested-With',
];

interface KeyValueEditorProps {
  /** The rows are HTTP headers: the key field suggests common names. */
  headerNames?: boolean;
  items: KeyValueItem[];
  onChange: (items: KeyValueItem[]) => void;
  allowFiles?: boolean;
  /** The whole body, so the per-request file limit counts every saved file. */
  body?: RequestBody;
}

export function KeyValueEditor({ items = [], onChange, allowFiles = false, body, headerNames = false }: KeyValueEditorProps) {
  const namesId = useId();
  const canEditFiles = useCanEditFiles();
  // Hashing a picked file takes a moment: write it into the rows as they are by then.
  const latest = useRef(items);
  latest.current = items;
  const [bulkMode, setIsBulkEdit] = useState(false);
  const [bulkText, setBulkText] = useState('');
  // The text cannot hold a file, so bulk edit is off while the rows have one.
  const hasFiles = items.some(i => i.type === 'file');
  const isBulkEdit = bulkMode && !hasFiles;
  // The rows as they were before the text was edited: where descriptions come back from, even after a key was
  // half-typed. Replaced when the rows change from anywhere else.
  const source = useRef(items);
  const typed = useRef('');

  // Sync bulk text when switching to bulk mode
  useEffect(() => {
    if (isBulkEdit) {
      // The rows just parsed from the text: writing them back would undo a half-typed line.
      if (JSON.stringify(items) === typed.current) return;
      source.current = items;
      const text = items
        .filter(i => i.key || i.value)
        .map(i => `${i.enabled ? '' : '// '}${i.key}:${i.value}`)
        .join('\n');
      setBulkText(text);
    } else typed.current = '';
  }, [isBulkEdit, items]);

  const handleBulkChange = (text: string) => {
    setBulkText(text);
    const rows = parseBulkRows(text, source.current);
    typed.current = JSON.stringify(rows);
    onChange(rows);
  };

  // Ensure there's always one empty row at the end for adding new items
  const displayItems = [...items];
  const lastItem = displayItems[displayItems.length - 1];
  
  if (!isBulkEdit && (!lastItem || lastItem.key !== '' || lastItem.value !== '' || lastItem.type === 'file')) {
    displayItems.push({ key: '', value: '', description: '', enabled: false });
  }

  const updateItem = (index: number, field: keyof KeyValueItem, value: any) => {
    const newItems = [...displayItems];
    newItems[index] = { ...newItems[index], [field]: value };
    
    // Auto-enable if key/value is typed and it was disabled (but only if it's not the empty row being initialized)
    if ((field === 'key' || field === 'value') && !newItems[index].enabled && value !== '') {
        newItems[index].enabled = true;
    }

    // Filter out completely empty trailing rows from the saved state, 
    // but we pass the actual items up to keep them in sync.
    const toSave = newItems.filter((item, i) => i !== newItems.length - 1 || item.key !== '' || item.value !== '' || item.type === 'file');
    onChange(toSave);
  };

  const noFile = { value: '', fileId: undefined, sha256: undefined, size: undefined, contentType: undefined, var: undefined };
  const patchRow = (index: number, patch: Partial<KeyValueItem>) => {
    const next = [...latest.current];
    next[index] = { ...(next[index] ?? { key: '', value: '', enabled: true, type: 'file' }), ...patch };
    onChange(next);
  };
  const pickFile = async (index: number, file: File) => {
    const ref = await attachFile(file, savedFileCount(body ?? { mode: 'form-data', formData: items }, latest.current[index]));
    patchRow(index, ref.var ? { ...noFile, var: ref.var, enabled: true } : { ...noFile, ...ref, value: file.name, enabled: true });
    return !ref.var;
  };

  const deleteItem = (index: number) => {
    const newItems = items.filter((_, i) => i !== index);
    onChange(newItems);
  };

  const cell = 'border-r border-border';
  // With files, Value gets most of a wide table, so a file's "Not saved" line stays on one line.
  const columns = `grid-cols-[2.5rem_1fr_1fr_1fr_2.5rem] @max-[480px]:grid-cols-[2.5rem_1fr_1fr_2.5rem] ${allowFiles ? '@min-[800px]:grid-cols-[2.5rem_1fr_4fr_1fr_2.5rem]' : ''}`;
  const field = 'w-full p-2 bg-transparent text-text placeholder:text-text-muted focus-visible:bg-surface focus-visible:-outline-offset-2';

  return (
    <div className="@container w-full text-sm flex flex-col h-full min-h-[160px]">
      <div className="flex flex-wrap justify-end items-center mb-2 shrink-0">
        {hasFiles && <span id="bulk-edit-blocked" data-testid="bulk-edit-blocked" className="text-xs text-text-muted">Bulk edit is off while there are File rows.</span>}
        <button
          type="button"
          onClick={() => setIsBulkEdit(!isBulkEdit)}
          disabled={hasFiles}
          aria-describedby={hasFiles ? 'bulk-edit-blocked' : undefined}
          className="disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed text-xs font-medium text-primary-strong dark:text-primary hover:underline rounded pointer-coarse:min-h-8 max-sm:min-h-8 px-2"
        >
          {isBulkEdit ? 'Key-value edit' : 'Bulk edit'}
        </button>
      </div>

      {isBulkEdit ? (
        <div className="flex-1 min-h-[160px] border border-border rounded-md bg-background p-1 focus-within:border-focus">
          <textarea
            aria-label="Bulk edit, one key:value per line"
            value={bulkText}
            onChange={(e) => handleBulkChange(e.target.value)}
            className="w-full h-full p-2 outline-none resize-none font-mono text-sm bg-transparent text-text"
            placeholder={`key:value
// disabled-key:value`}
            spellCheck={false}
          />
        </div>
      ) : (
        <div className="flex flex-col min-h-0 max-h-full border border-border rounded-md overflow-hidden">
          <div className={`grid ${columns} border-b border-border bg-surface text-text-muted text-xs font-medium shrink-0`}>
            <div className={`${cell} p-2`}></div>
            <div className={`${cell} p-2`}>Key</div>
            <div className={`${cell} p-2`}>Value</div>
            <div className={`${cell} p-2 @max-[480px]:hidden`}>Description</div>
            <div className="p-2"></div>
          </div>

          {headerNames && <datalist id={namesId}>{HEADER_NAMES.map((n) => <option key={n} value={n} />)}</datalist>}
          <div className="bg-background overflow-y-auto">
            {displayItems.map((item, i) => {
              const isLast = i === displayItems.length - 1;
              const rowName = item.key || `row ${i + 1}`;

              return (
                <div key={i} className={`grid ${columns} border-b border-border last:border-b-0 group text-text ${!isLast && !item.enabled ? 'opacity-50' : ''}`}>
                  <div className={`${cell} p-2 flex justify-center items-center`}>
                    {!isLast && (
                      <input
                        type="checkbox"
                        aria-label={`Enable ${rowName}`}
                        checked={item.enabled}
                        onChange={(e) => updateItem(i, 'enabled', e.target.checked)}
                        className="w-4 h-4 pointer-coarse:w-6 pointer-coarse:h-6 max-sm:w-6 max-sm:h-6 cursor-pointer accent-primary"
                      />
                    )}
                  </div>
                  <div className={`${cell} relative flex min-w-0 ${item.type === 'file' ? '@max-[480px]:col-span-2' : ''}`}>
                    <input
                      type="text"
                      data-testid={`kv-key-${i}`}
                      aria-label={`Key, row ${i + 1}`}
                      placeholder="Key"
                      autoComplete="off"
                      spellCheck={false}
                      list={headerNames ? namesId : undefined}
                      value={item.key}
                      onChange={(e) => updateItem(i, 'key', e.target.value)}
                      className={`${field} min-w-0 font-sans text-sm`}
                    />
                    {allowFiles && canEditFiles && (
                      <select
                        aria-label={`Type, row ${i + 1}`}
                        value={item.type || 'text'}
                        onChange={(e) => {
                          const type = e.target.value as 'text' | 'file';
                          if (type !== (item.type || 'text')) patchRow(i, { ...noFile, type, enabled: !isLast && item.enabled });
                        }}
                        className="self-center mr-1 shrink-0 text-2xs bg-surface text-text-muted border border-border rounded cursor-pointer pointer-coarse:min-h-8"
                      >
                        <option value="text">Text</option>
                        <option value="file">File</option>
                      </select>
                    )}
                  </div>
                  <div className={`${cell} flex min-w-0 ${item.type === 'file' ? '@max-[480px]:col-start-2 @max-[480px]:col-span-3 @max-[480px]:row-start-2 @max-[480px]:border-t' : ''}`}>
                    {item.type === 'file' && !allowFiles ? (
                      // A share link: the row is listed; the file and its name never travel.
                      <div className="w-full min-w-0 flex items-center gap-1.5 p-2 text-xs">
                        {item.var ? <span className="shrink-0 rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-mono text-primary-strong dark:text-primary">{`{{${item.var}}}`}</span> : <span className="shrink-0">File</span>}
                        {typeof item.size === 'number' && <span className="shrink-0 text-text-muted">{`· ${formatFileSize(item.size)}`}</span>}
                        <span data-testid="not-shared" title="Files are not included in share links." className="shrink-0 text-text-muted">· Not shared</span>
                      </div>
                    ) : item.type === 'file' ? (
                      <FileCell
                        index={i}
                        name={item.value}
                        fileRef={item}
                        body={body ?? { mode: 'form-data', formData: items }}
                        onFile={(file) => pickFile(i, file)}
                        onVar={(key) => patchRow(i, { ...noFile, var: key, type: 'file', enabled: true })}
                        onRemove={() => patchRow(i, noFile)}
                        onDeleteRow={() => deleteItem(i)}
                      />
                    ) : (
                      <VariableInput
                        data-testid={`kv-val-${i}`}
                        aria-label={`Value, row ${i + 1}`}
                        placeholder="Value"
                        value={item.value}
                        onChange={(val) => updateItem(i, 'value', val)}
                        className="w-full h-full bg-transparent has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-focus has-[input:focus-visible]:bg-surface"
                        style={{ padding: '0.5rem' }}
                      />
                    )}
                  </div>
                  {/* On a phone there is no Description column: it goes under the value. */}
                  <div className={`${cell} ${isLast && !item.description ? '@max-[480px]:hidden' : `@max-[480px]:col-start-2 @max-[480px]:col-span-2 @max-[480px]:border-t @max-[480px]:border-border ${item.type === 'file' ? '@max-[480px]:row-start-3' : '@max-[480px]:row-start-2'}`}`}>
                    <input
                      type="text"
                      aria-label={`Description, row ${i + 1}`}
                      placeholder="Description"
                      autoComplete="off"
                      value={item.description || ''}
                      onChange={(e) => updateItem(i, 'description', e.target.value)}
                      className={`${field} text-text-muted`}
                    />
                  </div>
                  <div className={`p-2 flex justify-center items-center @max-[480px]:row-start-1 @max-[480px]:col-start-4 ${item.type === 'file' && (item.value || item.var) ? '@max-[480px]:hidden' : ''}`}>
                    {!isLast && (
                      <button
                        type="button"
                        aria-label={`Delete ${rowName}`}
                        title="Delete"
                        onClick={() => deleteItem(i)}
                        className="text-text-muted hover:text-delete opacity-0 @max-[480px]:opacity-100 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity hit"
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

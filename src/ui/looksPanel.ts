/**
 * Looks Popover Panel for Drift
 * Displays Built-in Looks, Saved Looks (apply, rename, delete, save current),
 * and Sharing/Discovery actions (Surprise me, Copy link, Import, Export).
 */

import type { Look } from '@/types';
import { ICONS } from './icons';
import {
  addSavedLook,
  BUILTIN_LOOKS,
  createSurpriseLook,
  deleteSavedLook,
  encodeLookToHash,
  loadSavedLooks,
  renameSavedLook,
  type SavedLook,
  validateAndClampLook,
} from './looks';

export interface LooksPanelOptions {
  getCurrentLook: () => Look;
  onApplyLook: (look: Look) => void;
  onShowToast: (message: string) => void;
  onToggleChange?: (isOpen: boolean) => void;
  getTriggerButton?: () => HTMLButtonElement | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class LooksPanel {
  private el: HTMLElement;
  private options: LooksPanelOptions;
  private isOpen = false;
  private savedLooks: SavedLook[] = [];
  private activeBuiltinId: string | null = null;
  private isSavingInline = false;
  private editingSavedId: string | null = null;
  private isImporting = false;
  private importError: string | null = null;

  constructor(parent: HTMLElement, options: LooksPanelOptions) {
    this.options = options;
    this.savedLooks = loadSavedLooks();

    this.el = document.createElement('div');
    this.el.className = 'looks-popover glassmorphic-panel';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Looks and Sharing');
    this.el.setAttribute('aria-modal', 'false');

    parent.appendChild(this.el);

    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('mousedown', (e) => e.stopPropagation());

    this.render();
  }

  public getElement(): HTMLElement {
    return this.el;
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public open(): void {
    if (this.isOpen) return;
    this.savedLooks = loadSavedLooks();
    this.isOpen = true;
    this.el.classList.add('is-open');
    this.render();
    this.options.onToggleChange?.(true);
  }

  public close(returnFocus: boolean = false): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.isSavingInline = false;
    this.editingSavedId = null;
    this.isImporting = false;
    this.importError = null;
    this.el.classList.remove('is-open');
    this.options.onToggleChange?.(false);
    if (returnFocus) {
      this.options.getTriggerButton?.()?.focus();
    }
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close(false);
    } else {
      this.open();
    }
  }

  public handleEscape(): boolean {
    if (!this.isOpen) return false;
    if (this.isSavingInline || this.editingSavedId || this.isImporting) {
      this.isSavingInline = false;
      this.editingSavedId = null;
      this.isImporting = false;
      this.importError = null;
      this.render();
      return true;
    }
    this.close(true);
    return true;
  }

  private render(): void {
    const defaultSaveName = `Look ${this.savedLooks.length + 1}`;

    this.el.innerHTML = `
      <div class="popover-header">
        <span class="popover-title">Looks</span>
        <button type="button" class="popover-close-btn looks-close-btn" aria-label="Close Looks Popover" title="Close">
          ${ICONS.close}
        </button>
      </div>

      <div class="looks-section">
        <div class="looks-section-header">
          <span class="looks-section-label">Built-in</span>
        </div>
        <div class="looks-builtin-grid" role="group" aria-label="Built-in looks">
          ${BUILTIN_LOOKS.map((item) => {
            const isActive = this.activeBuiltinId === item.id;
            return `
              <button
                type="button"
                class="looks-builtin-btn ${isActive ? 'active' : ''}"
                data-builtin-id="${item.id}"
                title="${escapeHtml(item.subtitle)}"
              >
                <span class="looks-builtin-name">${escapeHtml(item.name)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="looks-section">
        <div class="looks-section-header">
          <span class="looks-section-label">Saved</span>
          <button type="button" class="looks-inline-action-btn" data-action="start-save">
            Save current
          </button>
        </div>

        ${
          this.isSavingInline
            ? `
          <form class="looks-inline-form" data-form="save">
            <input
              type="text"
              class="looks-inline-input"
              id="looks-save-name-input"
              value="${escapeHtml(defaultSaveName)}"
              maxlength="40"
              aria-label="New look name"
              placeholder="Look name"
            />
            <button type="submit" class="looks-inline-submit">Save</button>
            <button type="button" class="looks-inline-cancel" data-action="cancel-save">Cancel</button>
          </form>
        `
            : ''
        }

        <div class="looks-saved-list" role="list" aria-label="Saved looks">
          ${
            this.savedLooks.length === 0
              ? `<div class="looks-empty-note">No saved looks yet</div>`
              : this.savedLooks
                  .map((item) => {
                    if (this.editingSavedId === item.id) {
                      return `
                        <form class="looks-inline-form" data-form="rename" data-saved-id="${escapeHtml(item.id)}">
                          <input
                            type="text"
                            class="looks-inline-input"
                            id="looks-rename-input"
                            value="${escapeHtml(item.name)}"
                            maxlength="40"
                            aria-label="Rename look"
                          />
                          <button type="submit" class="looks-inline-submit">Save</button>
                          <button type="button" class="looks-inline-cancel" data-action="cancel-rename">Cancel</button>
                        </form>
                      `;
                    }
                    return `
                      <div class="looks-saved-row" role="listitem" data-saved-id="${escapeHtml(item.id)}">
                        <button
                          type="button"
                          class="looks-saved-apply-btn"
                          data-action="apply-saved"
                          data-saved-id="${escapeHtml(item.id)}"
                          title="Apply ${escapeHtml(item.name)}"
                        >
                          ${escapeHtml(item.name)}
                        </button>
                        <div class="looks-saved-row-actions">
                          <button
                            type="button"
                            class="looks-row-btn"
                            data-action="rename-saved"
                            data-saved-id="${escapeHtml(item.id)}"
                            aria-label="Rename ${escapeHtml(item.name)}"
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            class="looks-row-btn looks-row-btn-danger"
                            data-action="delete-saved"
                            data-saved-id="${escapeHtml(item.id)}"
                            aria-label="Delete ${escapeHtml(item.name)}"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>

      ${
        this.isImporting
          ? `
        <div class="looks-section looks-import-box">
          <div class="looks-section-header">
            <span class="looks-section-label">Import JSON</span>
            <label class="looks-inline-action-btn looks-file-label">
              File
              <input type="file" accept=".json,application/json" class="looks-file-input" />
            </label>
          </div>
          <textarea
            class="looks-import-textarea"
            rows="3"
            placeholder="Paste look JSON here..."
            aria-label="Paste look JSON"
          ></textarea>
          ${this.importError ? `<div class="looks-import-error">${escapeHtml(this.importError)}</div>` : ''}
          <div class="looks-import-actions">
            <button type="button" class="looks-inline-submit" data-action="apply-import">Apply</button>
            <button type="button" class="looks-inline-cancel" data-action="cancel-import">Cancel</button>
          </div>
        </div>
      `
          : ''
      }

      <div class="looks-actions-grid" role="group" aria-label="Look actions">
        <button type="button" class="looks-action-btn" data-action="surprise">Surprise me</button>
        <button type="button" class="looks-action-btn" data-action="copy-link">Copy link</button>
        <button type="button" class="looks-action-btn" data-action="toggle-import">Import</button>
        <button type="button" class="looks-action-btn" data-action="export">Export</button>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    const closeBtn = this.el.querySelector<HTMLButtonElement>('.looks-close-btn');
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close(true);
    });

    // Built-in looks
    this.el.querySelectorAll<HTMLButtonElement>('[data-builtin-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.builtinId;
        const found = BUILTIN_LOOKS.find((b) => b.id === id);
        if (!found) return;
        this.activeBuiltinId = found.id;
        this.options.onApplyLook(found.look);
        this.render();
      });
    });

    // Start inline save
    const startSaveBtn = this.el.querySelector<HTMLButtonElement>('[data-action="start-save"]');
    startSaveBtn?.addEventListener('click', () => {
      this.isSavingInline = true;
      this.editingSavedId = null;
      this.render();
      const input = this.el.querySelector<HTMLInputElement>('#looks-save-name-input');
      input?.focus();
      input?.select();
    });

    // Cancel inline save
    const cancelSaveBtn = this.el.querySelector<HTMLButtonElement>('[data-action="cancel-save"]');
    cancelSaveBtn?.addEventListener('click', () => {
      this.isSavingInline = false;
      this.render();
    });

    // Save form submit
    const saveForm = this.el.querySelector<HTMLFormElement>('form[data-form="save"]');
    saveForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.el.querySelector<HTMLInputElement>('#looks-save-name-input');
      const name = input?.value.trim() || `Look ${this.savedLooks.length + 1}`;
      this.savedLooks = addSavedLook(name, this.options.getCurrentLook());
      this.isSavingInline = false;
      this.options.onShowToast('Look saved');
      this.render();
    });

    // Apply saved look
    this.el.querySelectorAll<HTMLButtonElement>('[data-action="apply-saved"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.savedId;
        const found = this.savedLooks.find((s) => s.id === id);
        if (!found) return;
        this.activeBuiltinId = null;
        this.options.onApplyLook(found.look);
        this.render();
      });
    });

    // Rename saved look
    this.el.querySelectorAll<HTMLButtonElement>('[data-action="rename-saved"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.editingSavedId = btn.dataset.savedId ?? null;
        this.isSavingInline = false;
        this.render();
        const input = this.el.querySelector<HTMLInputElement>('#looks-rename-input');
        input?.focus();
        input?.select();
      });
    });

    // Cancel rename
    const cancelRenameBtn = this.el.querySelector<HTMLButtonElement>('[data-action="cancel-rename"]');
    cancelRenameBtn?.addEventListener('click', () => {
      this.editingSavedId = null;
      this.render();
    });

    // Rename form submit
    const renameForm = this.el.querySelector<HTMLFormElement>('form[data-form="rename"]');
    renameForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = renameForm.dataset.savedId;
      const input = this.el.querySelector<HTMLInputElement>('#looks-rename-input');
      if (id && input && input.value.trim()) {
        this.savedLooks = renameSavedLook(id, input.value.trim());
      }
      this.editingSavedId = null;
      this.render();
    });

    // Delete saved look
    this.el.querySelectorAll<HTMLButtonElement>('[data-action="delete-saved"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.savedId;
        if (!id) return;
        this.savedLooks = deleteSavedLook(id);
        this.render();
      });
    });

    // Surprise me
    const surpriseBtn = this.el.querySelector<HTMLButtonElement>('[data-action="surprise"]');
    surpriseBtn?.addEventListener('click', () => {
      this.activeBuiltinId = null;
      const next = createSurpriseLook(this.options.getCurrentLook());
      this.options.onApplyLook(next);
      this.render();
    });

    // Copy link
    const copyLinkBtn = this.el.querySelector<HTMLButtonElement>('[data-action="copy-link"]');
    copyLinkBtn?.addEventListener('click', async () => {
      try {
        const hash = await encodeLookToHash(this.options.getCurrentLook());
        const baseUrl = window.location.href.split('#')[0];
        const shareUrl = `${baseUrl}${hash}`;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(shareUrl);
        } else {
          const ta = document.createElement('textarea');
          ta.value = shareUrl;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        this.options.onShowToast('Link copied');
      } catch {
        this.options.onShowToast('Could not copy link');
      }
    });

    // Toggle import
    const toggleImportBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-import"]');
    toggleImportBtn?.addEventListener('click', () => {
      this.isImporting = !this.isImporting;
      this.importError = null;
      this.render();
      if (this.isImporting) {
        this.el.querySelector<HTMLTextAreaElement>('.looks-import-textarea')?.focus();
      }
    });

    const cancelImportBtn = this.el.querySelector<HTMLButtonElement>('[data-action="cancel-import"]');
    cancelImportBtn?.addEventListener('click', () => {
      this.isImporting = false;
      this.importError = null;
      this.render();
    });

    const applyImportBtn = this.el.querySelector<HTMLButtonElement>('[data-action="apply-import"]');
    applyImportBtn?.addEventListener('click', () => {
      const textarea = this.el.querySelector<HTMLTextAreaElement>('.looks-import-textarea');
      this.handleImportText(textarea?.value ?? '');
    });

    const fileInput = this.el.querySelector<HTMLInputElement>('.looks-file-input');
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        this.handleImportText(text);
      } catch {
        this.importError = 'Could not read file';
        this.render();
      }
    });

    // Export JSON
    const exportBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export"]');
    exportBtn?.addEventListener('click', () => {
      const look = this.options.getCurrentLook();
      const json = JSON.stringify(look, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `drift-look-${look.mode.toLowerCase()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.options.onShowToast('Look exported');
    });
  }

  private handleImportText(rawText: string): void {
    try {
      const parsed = JSON.parse(rawText);
      const validated = validateAndClampLook(parsed);
      if (!validated) {
        this.importError = 'Invalid look JSON or unsupported version';
        this.render();
        return;
      }
      this.activeBuiltinId = null;
      this.isImporting = false;
      this.importError = null;
      this.options.onApplyLook(validated);
      this.options.onShowToast('Look imported');
      this.render();
    } catch {
      this.importError = 'Invalid JSON syntax';
      this.render();
    }
  }

  public dispose(): void {
    this.el.remove();
  }
}

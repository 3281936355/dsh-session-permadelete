window.__ModuleLoader__.load({
  id: 'dsh-session-permadelete',
  factory(require) {
    const React = require('react');
    const z = require('zod');

    const PACKAGE = 'dsh-session-permadelete';
    const NS = 'sessionPermadelete';
    const h = React.createElement;

    const zh = {
      'menu.delete': '永久删除会话…',
      'dialog.title': '永久删除会话？',
      'dialog.description': '删除后无法恢复。会话记录、专用缓存、工作区关联和针对它的定时任务都会被清理；未出现在其他会话记录中的附件也会被删除。',
      'dialog.unnamed': '未命名会话',
      'dialog.planning': '正在检查会话…',
      'dialog.loadFailed': '无法读取会话信息：{message}',
      'dialog.deleteFailed': '删除失败：{message}',
      'dialog.sessions': '删除 {count} 个会话',
      'dialog.descendants': '同时删除 {count} 个隐藏的子代理或侧聊会话',
      'dialog.events': '{count} 条会话记录',
      'dialog.size': '占用约 {size}',
      'dialog.schedules': '{count} 个定时任务将停止并被移除',
      'dialog.attachments': '最多清理 {count} 个未出现在其他会话记录中的附件对象',
      'dialog.live': '会话正在运行，删除前会先停止并等待退出',
      'dialog.blocked': '无法删除：{reason}',
      'dialog.warnings': '会话已删除，但有以下残留：{message}',
      'dialog.cancel': '取消',
      'dialog.delete': '永久删除',
      'dialog.deleting': '正在删除…',
      'dialog.close': '关闭',
      'dialog.retry': '重试',
      'toast.done': '已永久删除会话「{title}」',
      'toast.failed': '删除会话失败：{message}',
      'blocked.not-found': '会话不存在，可能已经被删除',
      'blocked.invalid-id': '无效的会话 ID',
      'blocked.unsupported-backend': '当前会话存储后端不支持彻底删除',
      'blocked.layout-mismatch': '会话目录与 DSH 的预期布局不一致',
      'blocked.unsupported': '当前 DSH 无法安全地停止这个会话',
    };

    const en = {
      'menu.delete': 'Delete session permanently…',
      'dialog.title': 'Delete this session permanently?',
      'dialog.description': 'This cannot be undone. The conversation log, dedicated caches, workspace links, and scheduled tasks targeting it will be removed. Attachments not referenced by any other session record will also be deleted.',
      'dialog.unnamed': 'Untitled session',
      'dialog.planning': 'Checking this session…',
      'dialog.loadFailed': 'Could not read this session: {message}',
      'dialog.deleteFailed': 'Could not delete this session: {message}',
      'dialog.sessions': 'Delete {count} session(s)',
      'dialog.descendants': 'Also delete {count} hidden subagent or side conversation(s)',
      'dialog.events': '{count} session record(s)',
      'dialog.size': 'About {size} on disk',
      'dialog.schedules': '{count} scheduled task(s) will be stopped and removed',
      'dialog.attachments': 'Up to {count} attachment object(s) not referenced by another session record will be removed',
      'dialog.live': 'The session is running; it will be stopped and drained first',
      'dialog.blocked': 'Cannot delete: {reason}',
      'dialog.warnings': 'The session was deleted, but these items remain: {message}',
      'dialog.cancel': 'Cancel',
      'dialog.delete': 'Delete permanently',
      'dialog.deleting': 'Deleting…',
      'dialog.close': 'Close',
      'dialog.retry': 'Retry',
      'toast.done': 'Permanently deleted “{title}”',
      'toast.failed': 'Could not delete session: {message}',
      'blocked.not-found': 'The session no longer exists',
      'blocked.invalid-id': 'Invalid session ID',
      'blocked.unsupported-backend': 'This session store does not support permanent deletion',
      'blocked.layout-mismatch': 'The session directory does not match DSH’s expected layout',
      'blocked.unsupported': 'This DSH version cannot safely stop that session',
    };

    const CSS = `
      .dse-backdrop {
        position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center;
        padding: 16px; box-sizing: border-box; pointer-events: auto;
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 32%, transparent);
        backdrop-filter: blur(2px);
      }
      .dse-dialog {
        width: min(460px, 100%); max-height: calc(100vh - 32px); overflow: auto;
        padding: 22px; box-sizing: border-box; outline: none;
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-overlay);
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px;
        box-shadow: 0 20px 64px color-mix(in srgb, var(--dsw-alias-label-primary) 24%, transparent);
        font: inherit; line-height: 1.55;
      }
      .dse-head { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 10px; }
      .dse-badge {
        flex: 0 0 auto; width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center;
        color: var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
      }
      .dse-heading { margin: 1px 0 0; font-size: 18px; line-height: 1.35; font-weight: 650; }
      .dse-title {
        margin: 0 0 12px; padding: 8px 10px; border-radius: 8px; overflow-wrap: anywhere;
        font-weight: 600; background: var(--dsw-alias-bg-layer-2);
      }
      .dse-desc { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .dse-details { margin: 0 0 12px; padding: 10px 12px 10px 28px; border-radius: 9px;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .dse-details li + li { margin-top: 3px; }
      .dse-live { color: var(--dsw-alias-state-warn-primary); }
      .dse-box {
        margin: 0 0 12px; padding: 10px 12px; border-radius: 9px; font-size: 13px; overflow-wrap: anywhere;
      }
      .dse-error {
        color: var(--dsw-alias-state-error-primary);
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
      }
      .dse-warn {
        color: var(--dsw-alias-state-warn-primary);
        border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent);
      }
      .dse-loading { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; font-size: 13px;
        color: var(--dsw-alias-label-secondary); }
      .dse-spinner {
        width: 14px; height: 14px; flex: 0 0 auto; border-radius: 50%;
        border: 2px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-brand-primary);
        animation: dse-spin .8s linear infinite;
      }
      @keyframes dse-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .dse-spinner { animation-duration: 2.4s; } }
      .dse-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
      .dse-btn {
        appearance: none; border-radius: 8px; min-height: 34px; padding: 6px 14px; cursor: pointer;
        font: inherit; font-size: 13px; font-weight: 550; line-height: 1.4;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l2);
      }
      .dse-btn:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, var(--dsw-alias-bg-layer-1));
      }
      .dse-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dse-btn:disabled { opacity: .5; cursor: default; }
      .dse-btn-danger {
        color: var(--dsw-alias-state-error-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l1));
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, var(--dsw-alias-bg-layer-1));
      }
      .dse-btn-danger:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 19%, var(--dsw-alias-bg-layer-1));
      }
    `;

    function formatBytes(value) {
      const n = Number(value) || 0;
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    function TrashIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M2.5 4.25h11M6 4.25V2.75h4v1.5M4 4.25l.6 8.5h6.8l.6-8.5M6.6 6.75v3.75M9.4 6.75v3.75' }));
    }

    function createContribution() {
      const stringCodec = {
        mode: 'strict',
        typeSymbol: 'dsh-session-permadelete#SessionId',
        create: () => z.string(),
      };
      const resultCodec = {
        mode: 'strict',
        typeSymbol: 'dsh-session-permadelete#SessionPermadeleteResult',
        create: () => z.unknown(),
      };
      return {
        package: PACKAGE,
        descriptors: [
          {
            id: `${PACKAGE}#sessionPermadelete/plan`,
            service: 'sessionPermadelete', namespace: 'sessionPermadelete', method: 'plan',
            description: 'Inspect what deleting one Session would remove, without changing anything.',
            invocation: { kind: 'direct' },
            parameters: [{ name: 'sessionId', wire: 'sessionId', source: 'json', codec: stringCodec }],
            result: resultCodec,
          },
          {
            id: `${PACKAGE}#sessionPermadelete/erase`,
            service: 'sessionPermadelete', namespace: 'sessionPermadelete', method: 'erase',
            description: 'Permanently delete one Session and the state derived from it.',
            invocation: { kind: 'direct' },
            parameters: [{ name: 'sessionId', wire: 'sessionId', source: 'json', codec: stringCodec }],
            result: resultCodec,
          },
        ],
      };
    }

    function EraserDialog({ ui, t }) {
      const state = React.useSyncExternalStore(ui.subscribe, ui.getState, ui.getState);
      const dialogRef = React.useRef(null);
      const previousFocus = React.useRef(null);
      const open = state !== null;
      const sessionId = state?.sessionId;

      React.useEffect(() => {
        if (!open) return undefined;
        previousFocus.current = document.activeElement;
        const frame = requestAnimationFrame(() => {
          const dialog = dialogRef.current;
          if (!dialog) return;
          const target = dialog.querySelector('[data-dse-autofocus]') || dialog;
          if (target && typeof target.focus === 'function') target.focus();
        });
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            const current = ui.getState();
            if (current && current.phase !== 'deleting') {
              event.preventDefault();
              event.stopPropagation();
              ui.close();
            }
            return;
          }
          if (event.key !== 'Tab') return;
          const dialog = dialogRef.current;
          if (!dialog) return;
          const items = [...dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
            .filter(item => item.getAttribute('aria-hidden') !== 'true');
          if (items.length === 0) {
            event.preventDefault();
            dialog.focus();
            return;
          }
          const first = items[0];
          const last = items[items.length - 1];
          const active = document.activeElement;
          if (active === dialog || !dialog.contains(active)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          } else if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
          }
        };
        const onFocusIn = (event) => {
          const dialog = dialogRef.current;
          if (!dialog || !(event.target instanceof Node) || dialog.contains(event.target)) return;
          const target = dialog.querySelector('[data-dse-autofocus]:not([disabled])') || dialog;
          target.focus();
        };
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('focusin', onFocusIn, true);
        return () => {
          cancelAnimationFrame(frame);
          document.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('focusin', onFocusIn, true);
          document.body.style.overflow = previousOverflow;
          const previous = previousFocus.current;
          if (previous && previous.isConnected && typeof previous.focus === 'function') {
            setTimeout(() => { if (previous.isConnected) previous.focus(); }, 0);
          }
        };
      }, [open, sessionId, ui]);

      React.useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog || !state) return;
        if (state.phase === 'deleting') {
          dialog.focus();
          return;
        }
        if (state.phase === 'done' || state.phase === 'error') {
          const target = dialog.querySelector('[data-dse-autofocus]:not([disabled])') || dialog;
          target.focus();
        }
      }, [state?.phase]);

      if (!state) return null;

      const title = state.title || t('dialog.unnamed');
      const phase = state.phase;
      const plan = state.plan;
      const blocked = Boolean(plan && !plan.canDelete);
      const blockedKey = plan?.blockCode && Object.prototype.hasOwnProperty.call(zh, `blocked.${plan.blockCode}`)
        ? `blocked.${plan.blockCode}`
        : 'blocked.unsupported';
      const blockedReason = plan?.blockCode ? t(blockedKey) : (plan?.reason || t('blocked.unsupported'));
      const warnings = state.warnings || [];

      const detailRows = [];
      if (plan?.exists) {
        detailRows.push(t('dialog.sessions', { count: 1 }));
        if (plan.hiddenDescendants > 0) detailRows.push(t('dialog.descendants', { count: plan.hiddenDescendants }));
        if (plan.eventCount > 0) detailRows.push(t('dialog.events', { count: plan.eventCount }));
        if (plan.sizeBytes > 0) detailRows.push(t('dialog.size', { size: formatBytes(plan.sizeBytes) }));
        if (plan.scheduleCount > 0) detailRows.push(t('dialog.schedules', { count: plan.scheduleCount }));
        if (plan.attachmentCount > 0) detailRows.push(t('dialog.attachments', { count: plan.attachmentCount }));
      }

      const body = [];
      if (phase === 'planning') {
        body.push(h('div', { className: 'dse-loading', key: 'planning', role: 'status' },
          h('span', { className: 'dse-spinner', 'aria-hidden': true }),
          h('span', null, t('dialog.planning')),
        ));
      }
      if (phase === 'deleting') {
        body.push(h('div', { className: 'dse-loading', key: 'deleting', role: 'status' },
          h('span', { className: 'dse-spinner', 'aria-hidden': true }),
          h('span', null, t('dialog.deleting')),
        ));
      }
      if (state.error) {
        body.push(h('div', { className: 'dse-box dse-error', key: 'error', role: 'alert' }, state.error));
      }
      if (plan?.exists && detailRows.length > 0) {
        body.push(h('ul', { className: 'dse-details', key: 'details' },
          ...detailRows.map((line, index) => h('li', { key: String(index) }, line))));
      }
      if (plan?.live) {
        body.push(h('div', { className: 'dse-box dse-live', key: 'live' }, t('dialog.live')));
      }
      if (blocked) {
        body.push(h('div', { className: 'dse-box dse-error', key: 'blocked' },
          t('dialog.blocked', { reason: blockedReason })));
      }
      if (phase === 'done' && warnings.length > 0) {
        body.push(h('div', { className: 'dse-box dse-warn', key: 'warnings', role: 'alert' },
          t('dialog.warnings', { message: warnings.join('；') })));
      }

      const actions = [];
      if (phase === 'error') {
        actions.push(h('button', {
          type: 'button', className: 'dse-btn', key: 'cancel', 'data-dse-autofocus': true,
          onClick: () => ui.close(),
        }, t('dialog.close')));
        actions.push(h('button', {
          type: 'button', className: 'dse-btn', key: 'retry',
          onClick: () => ui.reload(),
        }, t('dialog.retry')));
      } else if (phase === 'done') {
        actions.push(h('button', {
          type: 'button', className: 'dse-btn', key: 'close', 'data-dse-autofocus': true,
          onClick: () => ui.close(),
        }, t('dialog.close')));
      } else {
        actions.push(h('button', {
          type: 'button', className: 'dse-btn', key: 'cancel', 'data-dse-autofocus': true,
          disabled: phase === 'deleting',
          onClick: () => ui.close(),
        }, t('dialog.cancel')));
        if (plan?.exists && plan.canDelete) {
          actions.push(h('button', {
            type: 'button', className: 'dse-btn dse-btn-danger', key: 'delete',
            disabled: phase !== 'ready',
            onClick: () => { void ui.confirm(); },
          }, phase === 'deleting' ? t('dialog.deleting') : t('dialog.delete')));
        }
      }

      return h('div', {
        className: 'dse-backdrop',
        onMouseDown: (event) => {
          if (event.target !== event.currentTarget) return;
          if (phase !== 'deleting') ui.close();
        },
      },
      h('style', null, CSS),
      h('div', {
        ref: dialogRef,
        className: 'dse-dialog',
        role: 'dialog',
        'aria-modal': true,
        'aria-labelledby': 'dse-title',
        'aria-describedby': 'dse-description',
        'aria-busy': phase === 'planning' || phase === 'deleting',
        tabIndex: -1,
        onMouseDown: (event) => event.stopPropagation(),
      },
      h('div', { className: 'dse-head' },
        h('span', { className: 'dse-badge' }, h(TrashIcon)),
        h('h2', { className: 'dse-heading', id: 'dse-title' }, t('dialog.title')),
      ),
      h('div', { className: 'dse-title' }, title),
      h('p', { className: 'dse-desc', id: 'dse-description' }, t('dialog.description')),
      ...body,
      h('div', { className: 'dse-actions' }, ...actions),
      ));
    }

    function makeUi(invoke, notifySuccess) {
      let state = null;
      let token = 0;
      const listeners = new Set();
      const emit = () => { for (const listener of [...listeners]) listener(); };
      const publish = (next) => { state = next; emit(); };
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      };
      const getState = () => state;

      const load = (base, nextToken) => {
        void invoke('plan', base.sessionId).then((result) => {
          if (token !== nextToken) return;
          if (!result.ok) {
            publish({ ...base, phase: 'error', error: result.message });
            return;
          }
          publish({ ...base, phase: 'ready', plan: result.value, error: null });
        });
      };

      const open = (sessionId, title) => {
        const nextToken = ++token;
        const base = { sessionId, title: title || '', phase: 'planning', plan: null, error: null, warnings: [] };
        publish(base);
        load(base, nextToken);
      };

      const reload = () => {
        if (!state) return;
        const nextToken = ++token;
        const base = { ...state, phase: 'planning', error: null, warnings: [] };
        publish(base);
        load({ ...base, plan: null }, nextToken);
      };

      const close = () => {
        token++;
        if (state) publish(null);
      };

      const confirm = async () => {
        if (!state || state.phase !== 'ready' || !state.plan?.canDelete) return;
        const nextToken = token;
        const current = state;
        publish({ ...current, phase: 'deleting', error: null, warnings: [] });
        const result = await invoke('erase', current.sessionId);
        if (token !== nextToken) return;
        if (!result.ok) {
          const message = result.message || 'Unknown error';
          publish({ ...current, phase: 'ready', error: message });
          return;
        }
        const value = result.value;
        if (value && value.ok) {
          const warnings = Array.isArray(value.warnings) ? value.warnings : [];
          if (warnings.length > 0) {
            publish({ ...current, phase: 'done', warnings, error: null });
            return;
          }
          const title = current.title || 'untitled session';
          close();
          notifySuccess(title);
          return;
        }
        publish({
          ...current,
          phase: 'ready',
          error: value?.message || 'The host did not confirm deletion.',
          warnings: Array.isArray(value?.warnings) ? value.warnings : [],
        });
      };

      return { open, reload, close, confirm, subscribe, getState };
    }

    return {
      inject: ['remote', 'slots', 'contextMenus', 'locale'],
      async apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-permadelete: dictionaries');
        const t = ctx.locale.bind(NS);
        const contribution = createContribution();
        await ctx.remote.$mount(contribution);

        const invoke = async (method, ...args) => {
          try {
            // Dynamic Remote namespaces are services in their own right. They
            // mount after $mount() and are resolved by ctx.get() here because
            // they cannot be listed in this plugin's initial inject array.
            const namespace = ctx.get('remote.sessionPermadelete');
            if (!namespace) return { ok: false, message: 'sessionPermadelete Remote namespace is unavailable' };
            const result = await namespace[method](...args);
            if (result.ok) return { ok: true, value: result.value };
            return { ok: false, message: result.error?.message || String(result.error) };
          } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
          }
        };

        const notify = (text, success) => {
          try {
            if (typeof ctx.contextMenus.notify === 'function') {
              ctx.contextMenus.notify(text, success);
              return;
            }
          } catch {
            // The modal has already closed; a missing toast must not make a successful deletion look failed.
          }
          ctx.logger?.info?.(text);
        };

        const ui = makeUi(
          invoke,
          (title) => notify(t('toast.done', { title: title || t('dialog.unnamed') }), true),
        );

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: 'sessionPermadelete.trash',
        }, TrashIcon));

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-permadelete.dialog',
          order: 100,
          inject: () => ({ ui, t }),
        }, EraserDialog));

        ctx.effect(() => ctx.contextMenus.register({
          id: 'sessionPermadelete.delete',
          target: 'session',
          order: 700,
          resolve: (target) => [{
            id: 'sessionPermadelete.delete',
            label: t('menu.delete'),
            icon: { key: 'sessionPermadelete.trash' },
            separatorBefore: true,
            run: () => { ui.open(target.sessionId, target.displayTitle); },
          }],
        }), 'session-permadelete: session menu');
      },
    };
  },
});

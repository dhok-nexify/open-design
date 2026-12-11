'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
} from 'react';
import { Button, Dialog, Input } from '@open-design/components';
import type {
  NextorePermissionGroup,
  NextorePermissionMember,
  NextoreProjectPermissionItem,
  NextoreProjectPermissionRights,
  NextoreProjectPermissions,
  SaveNextoreProjectPermissionsRequest,
} from '@open-design/contracts';

import { Icon } from '../components/Icon';
import { useT } from '../i18n';
import {
  fetchPermissionGroups,
  fetchPermissionMembers,
  fetchProjectPermissions,
  mergePermissionRows,
  rightsForRole,
  roleForRights,
  saveProjectPermissions,
  type ProjectAccessRole,
} from './project-permissions';
import styles from './ProjectPermissionsDialog.module.css';

type Translate = ReturnType<typeof useT>;

const ROLE_LABELS: Record<ProjectAccessRole, Parameters<Translate>[0]> = {
  manager: 'nextoreTeam.roleManager',
  editor: 'nextoreTeam.roleEditor',
  reader: 'nextoreTeam.roleReader',
};

const ROLE_HINTS: Record<ProjectAccessRole, Parameters<Translate>[0]> = {
  manager: 'nextorePermissions.roleManagerHint',
  editor: 'nextorePermissions.roleEditorHint',
  reader: 'nextorePermissions.roleReaderHint',
};

const ROLE_CHOICES = Object.keys(ROLE_LABELS) as ProjectAccessRole[];

/**
 * One row per member or group and exactly one role each.
 *
 * The drawer no longer exposes the eight native rights as checkboxes: the role
 * is the only thing an administrator picks, and the rights set behind it is
 * written on save. Legacy grants that match no role read as "Custom" and keep
 * their rights untouched until someone chooses a role for them.
 */
function PermissionRoleList({
  rows,
  readOnly,
  emptyLabel,
  caption,
  t,
  onRoleChange,
  onRemove,
}: {
  rows: NextoreProjectPermissionItem[];
  readOnly: boolean;
  emptyLabel: string;
  caption: string;
  t: Translate;
  onRoleChange?: (index: number, role: ProjectAccessRole) => void;
  onRemove?: (index: number) => void;
}) {
  // Each row's capability line is the select's description, so the two need a
  // stable pair of ids. The hook stays above the empty return to keep order.
  const hintBase = useId();
  if (rows.length === 0) {
    return <p className={styles.empty}>{emptyLabel}</p>;
  }
  return (
    <ul className={styles.roleList} aria-label={caption}>
      {rows.map((row, index) => {
        const rowReadOnly = readOnly || row.inherited || row.recordType === 'owner';
        // An unnamed owner row is the platform's own id-only record; users get
        // the role word instead of a number they cannot interpret.
        const name = row.name.trim()
          || t(row.recordType === 'group'
            ? 'nextorePermissions.group'
            : row.recordType === 'owner'
              ? 'nextorePermissions.owner'
              : 'nextorePermissions.member');
        const named = row.name.trim().length > 0;
        const role = roleForRights(row.rights);
        const roleName = role === 'custom'
          ? t('nextorePermissions.roleCustom')
          : t(ROLE_LABELS[role]);
        const hint = role === 'custom'
          ? t('nextorePermissions.roleCustomHint')
          : t(ROLE_HINTS[role]);
        return (
          <li key={row.recordType + ':' + row.recordId} className={styles.roleRow}>
            <span className={styles.record}>
              <span className={styles.recordIcon} aria-hidden>
                <Icon name={row.recordType === 'group' ? 'users' : 'user'} size={13} />
              </span>
              <span className={styles.recordName}>{name}</span>
              {row.recordType === 'owner' && named ? (
                <span className={styles.badge}>{t('nextorePermissions.owner')}</span>
              ) : null}
              {row.inherited ? (
                <span className={styles.badge}>{t('nextorePermissions.inherited')}</span>
              ) : null}
            </span>
            <span className={styles.roleField}>
              {rowReadOnly ? (
                <span className={styles.roleValue}>{roleName}</span>
              ) : (
                <select
                  className={styles.roleSelect}
                  value={role}
                  aria-label={t('nextoreTeam.roleForGroup', { group: name })}
                  aria-describedby={hintBase + '-hint-' + index}
                  onChange={(event) => {
                    const next = event.currentTarget.value as ProjectAccessRole | 'custom';
                    if (!onRoleChange || next === 'custom') return;
                    onRoleChange(index, next);
                  }}
                >
                  {role === 'custom' ? (
                    <option value="custom" disabled>{t('nextorePermissions.roleCustom')}</option>
                  ) : null}
                  {ROLE_CHOICES.map((choice) => (
                    <option key={choice} value={choice}>{t(ROLE_LABELS[choice])}</option>
                  ))}
                </select>
              )}
              {rowReadOnly ? null : (
                <span className={styles.roleHint} id={hintBase + '-hint-' + index}>{hint}</span>
              )}
            </span>
            <span className={styles.roleAction}>
              {rowReadOnly || !onRemove ? null : (
                <button
                  type="button"
                  className={styles.remove}
                  aria-label={t('nextorePermissions.remove') + ' ' + name}
                  onClick={() => onRemove(index)}
                >
                  <Icon name="close" size={13} />
                </button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

interface GroupNode extends NextorePermissionGroup {
  children: GroupNode[];
}

function buildGroupTree(groups: NextorePermissionGroup[]): GroupNode[] {
  const byId = new Map<number, GroupNode>();
  for (const group of groups) byId.set(group.id, { ...group, children: [] });
  const roots: GroupNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId > 0 ? byId.get(node.parentId) : undefined;
    if (parent && parent.id !== node.id) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function GroupTreeNode({
  node,
  level,
  selected,
  onToggle,
  t,
}: {
  node: GroupNode;
  level: number;
  selected: Set<number>;
  onToggle: (group: NextorePermissionGroup) => void;
  t: Translate;
}) {
  const [expanded, setExpanded] = useState(level < 2);
  const hasChildren = node.children.length > 0;
  return (
    <li
      role="treeitem"
      aria-expanded={hasChildren ? expanded : undefined}
      aria-level={level + 1}
      aria-selected={selected.has(node.id)}
    >
      <div className={styles.treeRow}>
        {hasChildren ? (
          <button
            type="button"
            className={styles.disclosure}
            aria-label={(expanded ? t('nextorePermissions.collapse') : t('nextorePermissions.expand')) + ' ' + node.name}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
          </button>
        ) : (
          <span className={styles.disclosureSpacer} aria-hidden />
        )}
        <label className={styles.treeLabel}>
          <input
            type="checkbox"
            checked={selected.has(node.id)}
            onChange={() => onToggle(node)}
          />
          <span>{node.name || '#' + node.id}</span>
        </label>
      </div>
      {hasChildren && expanded ? (
        <ul role="group" className={styles.treeChildren}>
          {node.children.map((child) => (
            <GroupTreeNode
              key={child.id}
              node={child}
              level={level + 1}
              selected={selected}
              onToggle={onToggle}
              t={t}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function GroupMemberPicker({
  projectId,
  open,
  onClose,
  onConfirm,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onConfirm: (groups: NextorePermissionGroup[], members: NextorePermissionMember[]) => void;
}) {
  const t = useT();
  const titleId = useId();
  // One query drives both lookups: a person types a name once and sees every
  // group and person that matches, instead of guessing which of two boxes owns
  // the name they want.
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<NextorePermissionGroup[]>([]);
  const [members, setMembers] = useState<NextorePermissionMember[]>([]);
  const [selectedGroups, setSelectedGroups] = useState<Map<number, NextorePermissionGroup>>(new Map());
  const [selectedMembers, setSelectedMembers] = useState<Map<number, NextorePermissionMember>>(new Map());
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [membersLoading, setMembersLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasQuery = query.trim().length > 0;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setGroups([]);
    setMembers([]);
    setSelectedGroups(new Map());
    setSelectedMembers(new Map());
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setGroupsLoading(true);
      void fetchPermissionGroups(projectId, query)
        .then((result) => {
          if (!cancelled) setGroups(result.groups);
        })
        .catch(() => {
          if (!cancelled) setError(t('nextorePermissions.loadFailed'));
        })
        .finally(() => {
          if (!cancelled) setGroupsLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, projectId, query, t]);

  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      setMembers([]);
      setMembersLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setMembersLoading(true);
      void fetchPermissionMembers(projectId, query)
        .then((result) => {
          if (!cancelled) setMembers(result);
        })
        .catch(() => {
          if (!cancelled) setError(t('nextorePermissions.loadFailed'));
        })
        .finally(() => {
          if (!cancelled) setMembersLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, projectId, query, t]);

  const tree = useMemo(() => buildGroupTree(groups), [groups]);
  const selectedGroupIds = useMemo(
    () => new Set(selectedGroups.keys()),
    [selectedGroups],
  );

  const groupLabel = (group: NextorePermissionGroup) =>
    group.name.trim() || t('nextorePermissions.group');
  const memberLabel = (member: NextorePermissionMember) =>
    member.fullName.trim() || member.login.trim() || t('nextorePermissions.member');

  function toggleGroup(group: NextorePermissionGroup): void {
    setSelectedGroups((current) => {
      const next = new Map(current);
      if (next.has(group.id)) next.delete(group.id);
      else next.set(group.id, group);
      return next;
    });
  }

  function toggleMember(member: NextorePermissionMember): void {
    setSelectedMembers((current) => {
      const next = new Map(current);
      if (next.has(member.id)) next.delete(member.id);
      else next.set(member.id, member);
      return next;
    });
  }

  function onTreeKeyDown(event: KeyboardEvent<HTMLUListElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    if (items.length === 0) return;
    const activeItem = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]');
    const index = activeItem ? items.indexOf(activeItem) : -1;
    const next = event.key === 'ArrowDown' ? items[index + 1] : items[index - 1];
    if (!next) return;
    event.preventDefault();
    next.querySelector<HTMLElement>('button, input')?.focus();
  }

  const selectedCount = selectedGroups.size + selectedMembers.size;
  if (!open) return null;

  return (
    <Dialog
      className={styles.pickerDialog}
      ariaLabelledBy={titleId}
      onClose={onClose}
      closeOnBackdrop
      closeOnEscape
      data-testid="nextore-permission-picker"
    >
      <div className={styles.header}>
        <div>
          <h2 id={titleId} className={styles.title}>{t('nextorePermissions.addTitle')}</h2>
          <p className={styles.description}>{t('nextorePermissions.selectHint')}</p>
        </div>
        <button type="button" className={styles.close} onClick={onClose} aria-label={t('common.close')}>
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className={styles.pickerBody}>
        <label className={styles.field}>
          <span className={styles.label}>{t('nextorePermissions.searchLabel')}</span>
          <Input
            type="search"
            value={query}
            autoFocus
            placeholder={t('nextorePermissions.searchPlaceholder')}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>

        {error ? <p className={styles.error} role="alert">{error}</p> : null}

        {/* What is already picked stays visible while the list below keeps
            changing with the query. */}
        {selectedCount > 0 ? (
          <ul className={styles.chips} aria-label={t('nextorePermissions.selected')}>
            {Array.from(selectedGroups.values()).map((group) => (
              <li key={'group:' + group.id}>
                <button
                  type="button"
                  className={styles.chip}
                  aria-label={t('nextorePermissions.remove') + ' ' + groupLabel(group)}
                  onClick={() => toggleGroup(group)}
                >
                  <Icon name="users" size={12} />
                  <span className={styles.chipLabel}>{groupLabel(group)}</span>
                  <Icon name="close" size={11} />
                </button>
              </li>
            ))}
            {Array.from(selectedMembers.values()).map((member) => (
              <li key={'member:' + member.id}>
                <button
                  type="button"
                  className={styles.chip}
                  aria-label={t('nextorePermissions.remove') + ' ' + memberLabel(member)}
                  onClick={() => toggleMember(member)}
                >
                  <Icon name="user" size={12} />
                  <span className={styles.chipLabel}>{memberLabel(member)}</span>
                  <Icon name="close" size={11} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>{t('nextorePermissions.noneSelected')}</p>
        )}

        <div className={styles.results}>
          <section aria-labelledby={titleId + '-groups'}>
            <h3 id={titleId + '-groups'} className={styles.resultHeading}>{t('nextorePermissions.group')}</h3>
            {groupsLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
            {!groupsLoading && tree.length === 0 ? (
              <p className={styles.empty}>{t('nextorePermissions.noGroups')}</p>
            ) : null}
            {tree.length > 0 ? (
              <ul className={styles.tree} role="tree" aria-label={t('nextorePermissions.group')} aria-multiselectable="true" onKeyDown={onTreeKeyDown}>
                {tree.map((node) => (
                  <GroupTreeNode
                    key={node.id}
                    node={node}
                    level={0}
                    selected={selectedGroupIds}
                    onToggle={toggleGroup}
                    t={t}
                  />
                ))}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby={titleId + '-members'}>
            <h3 id={titleId + '-members'} className={styles.resultHeading}>{t('nextorePermissions.member')}</h3>
            {!hasQuery ? (
              <p className={styles.empty}>{t('nextorePermissions.noMembers')}</p>
            ) : null}
            {hasQuery && membersLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
            {hasQuery && !membersLoading && members.length === 0 ? (
              <p className={styles.empty}>{t('nextorePermissions.noResults')}</p>
            ) : null}
            {members.length > 0 ? (
              <ul className={styles.memberList}>
                {members.map((member) => (
                  <li key={member.id}>
                    <label className={styles.memberRow}>
                      <input
                        type="checkbox"
                        checked={selectedMembers.has(member.id)}
                        onChange={() => toggleMember(member)}
                      />
                      <span className={styles.memberText}>
                        <span>{memberLabel(member)}</span>
                        {member.email ? <small>{member.email}</small> : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>
      </div>

      <div className={styles.footer}>
        <span className={styles.count}>
          {t('nextorePermissions.selectedCount', { count: selectedCount })}
        </span>
        <Button type="button" onClick={onClose}>{t('common.cancel')}</Button>
        <Button
          type="button"
          variant="primary"
          disabled={selectedCount === 0}
          onClick={() => onConfirm(Array.from(selectedGroups.values()), Array.from(selectedMembers.values()))}
        >
          {selectedCount > 0
            ? t('nextorePermissions.addCount', { count: selectedCount })
            : t('nextorePermissions.confirmAdd')}
        </Button>
      </div>
    </Dialog>
  );
}
export function ProjectPermissionsDialog({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<NextoreProjectPermissions | null>(null);
  const [customRows, setCustomRows] = useState<NextoreProjectPermissionItem[]>([]);
  const [inheritedRows, setInheritedRows] = useState<NextoreProjectPermissionItem[]>([]);
  const [isInherit, setIsInherit] = useState(true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchProjectPermissions(projectId);
      setSnapshot(next);
      setCustomRows(next.customized);
      setInheritedRows(next.inherited);
      setIsInherit(next.isInherit);
    } catch {
      setError(t('nextorePermissions.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [projectId, t]);

  useEffect(() => {
    if (!open) return;
    setSaved(false);
    setPickerOpen(false);
    void load();
  }, [open, load]);

  function changeRole(index: number, role: ProjectAccessRole): void {
    setSaved(false);
    setCustomRows((current) => current.map((row, rowIndex) => (
      rowIndex === index ? { ...row, rights: rightsForRole(role) } : row
    )));
  }

  function removeRow(index: number): void {
    setSaved(false);
    setCustomRows((current) => current.filter((_, rowIndex) => rowIndex !== index));
  }

  function addSelected(groups: NextorePermissionGroup[], members: NextorePermissionMember[]): void {
    setSaved(false);
    setCustomRows((current) => {
      const seen = new Set(current.map((row) => row.recordType + ':' + row.recordId));
      const next = [...current];
      // New grants start as Reader; raising one is a single pick in the role
      // column, not a second trip through the rights matrix.
      const baseRights = (): NextoreProjectPermissionRights => rightsForRole('reader');
      for (const group of groups) {
        const key = 'group:' + group.id;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({
          recordId: group.id,
          recordType: 'group',
          name: group.name,
          inherited: false,
          rights: baseRights(),
        });
      }
      for (const member of members) {
        const key = 'member:' + member.id;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({
          recordId: member.id,
          recordType: 'member',
          name: member.fullName || member.login || '#' + member.id,
          inherited: false,
          rights: baseRights(),
        });
      }
      return next;
    });
    setPickerOpen(false);
  }

  // What the list shows: direct grants, plus the workspace's rows while this
  // project still follows them. The platform can name the same record twice, so
  // one merged list is what a person expects to read.
  const visibleRows = mergePermissionRows(customRows, isInherit ? inheritedRows : []);
  const hasManager = visibleRows.some((row) => row.rights.manage);
  // A legacy grant that matches no role must be re-stated explicitly, so the
  // save stays blocked until every row names one of the three roles.
  const hasCustomRole = customRows.some((row) => roleForRights(row.rights) === 'custom');
  const canEdit = snapshot?.canManage === true;

  async function save(): Promise<void> {
    if (!canEdit || !hasManager || hasCustomRole || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    const body: SaveNextoreProjectPermissionsRequest = {
      isInherit,
      // The page no longer asks: writing the same ACL onto every generated file
      // was a bulk write nobody could predict. Projects grant at the folder, and
      // NexTore resolves a child through its parent.
      applyToAllChildren: false,
      items: customRows.map((row) => ({
        recordType: row.recordType,
        recordId: row.recordId,
        rights: row.rights,
      })),
    };
    try {
      await saveProjectPermissions(projectId, body);
      setSaved(true);
      // A successful write is the product result; a failed refresh must not
      // relabel it as a failed save. The next open loads the canonical state.
      try {
        const next = await fetchProjectPermissions(projectId);
        setSnapshot(next);
        setCustomRows(next.customized);
        setInheritedRows(next.inherited);
        setIsInherit(next.isInherit);
      } catch {
        // Keep the confirmed save state; the drawer can be reopened to refresh.
      }
    } catch {
      setError(t('nextorePermissions.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <>
      <Dialog
        className={styles.dialog}
        ariaLabelledBy={titleId}
        onClose={onClose}
        closeOnBackdrop={!saving}
        closeOnEscape={!saving}
        data-testid="nextore-project-permissions"
      >
        <div className={styles.header}>
          <div>
            <h2 id={titleId} className={styles.title}>{t('nextorePermissions.title')}</h2>
            <p className={styles.description}>{t('nextorePermissions.description')}</p>
          </div>
          <button type="button" className={styles.close} onClick={onClose} disabled={saving} aria-label={t('common.close')}>
            <Icon name="close" size={16} />
          </button>
        </div>

        {loading ? (
          <p className={styles.hint}>{t('common.loading')}</p>
        ) : error && !snapshot ? (
          <div className={styles.errorBlock} role="alert">
            <p>{error}</p>
            <Button type="button" onClick={() => { void load(); }}>{t('nextorePermissions.retry')}</Button>
          </div>
        ) : snapshot ? (
          <div className={styles.body}>
            {!canEdit ? <p className={styles.warning}>{t('nextorePermissions.readOnly')}</p> : null}

            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>{t('nextorePermissions.projectAccess')}</h3>
              <PermissionRoleList
                rows={visibleRows}
                readOnly={!canEdit}
                emptyLabel={t('nextorePermissions.noCustom')}
                caption={t('nextorePermissions.projectAccess')}
                t={t}
                onRoleChange={changeRole}
                onRemove={removeRow}
              />
              <div className={styles.sectionActions}>
                <Button type="button" onClick={() => setPickerOpen(true)} disabled={!canEdit || saving}>
                  <Icon name="plus" size={14} /> {t('nextorePermissions.add')}
                </Button>
              </div>
              {hasCustomRole ? (
                <p className={styles.warning}>{t('nextorePermissions.customRoleBlocked')}</p>
              ) : null}
              {!hasManager ? <p className={styles.warning}>{t('nextorePermissions.managerRequired')}</p> : null}
            </section>

            {/* The workspace rule used to sit above the list as a bare checkbox,
                where nobody could tell what turning it off would do. It now
                closes the page with the consequence spelled out. */}
            <section className={styles.inheritBlock}>
              <label className={styles.inlineCheck}>
                <input
                  type="checkbox"
                  checked={isInherit}
                  disabled={!canEdit}
                  aria-describedby={isInherit ? 'nextore-permissions-inherit-hint' : undefined}
                  onChange={(event) => {
                    setIsInherit(event.currentTarget.checked);
                    setSaved(false);
                  }}
                />
                <span>{t('nextorePermissions.inherit')}</span>
              </label>
              <p className={styles.helper} id="nextore-permissions-inherit-hint">
                {isInherit ? t('nextorePermissions.inheritOnHint') : t('nextorePermissions.inheritOffHint')}
              </p>
            </section>

            {error ? <p className={styles.error} role="alert">{error}</p> : null}
            {saved ? <p className={styles.saved} role="status">{t('nextorePermissions.saved')}</p> : null}
          </div>
        ) : null}

        <div className={styles.footer}>
          <Button type="button" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button
            type="button"
            variant="primary"
            disabled={!canEdit || !hasManager || hasCustomRole || saving || loading}
            onClick={() => { void save(); }}
          >
            {saving ? t('nextorePermissions.saving') : t('common.save')}
          </Button>
        </div>
      </Dialog>
      <GroupMemberPicker
        projectId={projectId}
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onConfirm={addSelected}
      />
    </>
  );
}

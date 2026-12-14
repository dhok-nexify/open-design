'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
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

const rowKey = (row: { recordType: string; recordId: number }) => row.recordType + ':' + row.recordId;

/** Mirrors DesignerDirectoryService: 500 groups carry a flag, 50 members do not. */
const GROUP_RESULT_CAP = 500;
const MEMBER_RESULT_CAP = 50;

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return (parts[0] ?? '').slice(0, 1).toUpperCase();
  return ((parts[0] ?? '').slice(0, 1) + (parts[parts.length - 1] ?? '').slice(0, 1)).toUpperCase();
}

/**
 * Marks the first place a query matched, so a row that matched inside an
 * email is explainable. The marker is a background only: padding or a border
 * would turn part of a word into a separate box.
 */
function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className={styles.mark}>{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  );
}

/**
 * One row per person or group and exactly one role each.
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
  original,
  onRoleChange,
  onRemove,
}: {
  rows: NextoreProjectPermissionItem[];
  readOnly: boolean;
  emptyLabel: string;
  caption: string;
  t: Translate;
  /** The roles as loaded, so a row can say whether it is new or changed. */
  original: Map<string, NextoreProjectPermissionItem>;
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
        // Only rows this page can change carry a change tag; a workspace row is
        // neither new nor edited here, and the owner never moves.
        const before = original.get(rowKey(row));
        const status = rowReadOnly || row.recordType === 'owner'
          ? null
          : !before
            ? t('nextorePermissions.newTag')
            : roleForRights(before.rights) !== role
              ? t('nextorePermissions.changedTag')
              : null;
        return (
          <li key={rowKey(row)} className={styles.roleRow}>
            <span className={styles.record}>
              <span
                className={row.recordType === 'group' ? styles.groupAvatar : styles.memberAvatar}
                aria-hidden
              >
                {row.recordType === 'group'
                  ? <Icon name="users" size={15} />
                  : named ? initialsOf(name) : <Icon name="user" size={15} />}
              </span>
              <span className={styles.recordText}>
                <span className={styles.recordLine}>
                  <span className={styles.recordName}>{name}</span>
                  {row.recordType === 'owner' && named ? (
                    <span className={styles.badge}>{t('nextorePermissions.owner')}</span>
                  ) : null}
                  {row.inherited ? (
                    <span className={styles.badge}>{t('nextorePermissions.inherited')}</span>
                  ) : null}
                  {status ? <span className={styles.statusTag}>{status}</span> : null}
                </span>
                {/* A named owner already carries the Owner badge, so repeating
                    it as the row's meta line said the same word twice. */}
                {named && row.recordType !== 'owner' ? (
                  <span className={styles.recordMeta}>
                    {row.recordType === 'group'
                      ? t('nextorePermissions.group')
                      : t('nextorePermissions.member')}
                  </span>
                ) : null}
              </span>
            </span>
            <span className={styles.roleField}>
              {rowReadOnly ? (
                <span className={styles.roleValue} title={row.recordType === 'owner'
                  ? t('nextorePermissions.ownerLockHint')
                  : undefined}>
                  {row.recordType === 'owner' ? <Icon name="lock" size={12} /> : null}
                  {roleName}
                </span>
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
  disabledIds,
  query,
  onToggle,
  t,
}: {
  node: GroupNode;
  level: number;
  selected: Set<number>;
  disabledIds: Set<number>;
  query: string;
  onToggle: (group: NextorePermissionGroup) => void;
  t: Translate;
}) {
  const [expanded, setExpanded] = useState(level < 1);
  const hasChildren = node.children.length > 0;
  const alreadyAdded = disabledIds.has(node.id);
  return (
    <li
      role="treeitem"
      aria-expanded={hasChildren ? expanded : undefined}
      aria-level={level + 1}
      aria-selected={selected.has(node.id) || alreadyAdded}
    >
      <div className={styles.treeRow} data-level={level}>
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
        <label className={styles.treeLabel} data-disabled={alreadyAdded ? 'true' : undefined}>
          <input
            type="checkbox"
            checked={alreadyAdded || selected.has(node.id)}
            disabled={alreadyAdded}
            onChange={() => onToggle(node)}
          />
          <span className={styles.treeText}>
            {/* One span around the highlighted name: as a direct flex child
                the <mark> and the text around it became separate items and
                the container gap pushed them apart. */}
            <span className={styles.treeName}>
              <Highlight text={node.name || t('nextorePermissions.group')} query={query} />
            </span>
            {alreadyAdded ? (
              <small className={styles.alreadyTag}>
                {'· ' + t('nextorePermissions.alreadyAdded')}
              </small>
            ) : null}
          </span>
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
              disabledIds={disabledIds}
              query={query}
              onToggle={onToggle}
              t={t}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * The add row lives inside the permissions sheet: one search matches groups and
 * people, the role is chosen before they join, and nothing opens a second
 * dialog on top of the list the administrator is already reading.
 */
function AddPeopleRow({
  projectId,
  existingIds,
  disabled,
  t,
  onAdd,
}: {
  projectId: string;
  existingIds: Set<string>;
  disabled: boolean;
  t: Translate;
  onAdd: (
    groups: NextorePermissionGroup[],
    members: NextorePermissionMember[],
    role: ProjectAccessRole,
  ) => void;
}) {
  // `input` is what the field shows; `query` is the settled value the lists
  // are fetched and highlighted for. Typing therefore never re-renders a
  // 500-row tree on each keystroke.
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  // Open on focus, not only after typing: someone who does not know the
  // group names needs to be able to browse the list.
  const [open, setOpen] = useState(false);
  const blockRef = useRef<HTMLDivElement | null>(null);
  const [groups, setGroups] = useState<NextorePermissionGroup[]>([]);
  const [members, setMembers] = useState<NextorePermissionMember[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsTruncated, setGroupsTruncated] = useState(false);
  const [membersLoading, setMembersLoading] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<Map<number, NextorePermissionGroup>>(new Map());
  const [selectedMembers, setSelectedMembers] = useState<Map<number, NextorePermissionMember>>(new Map());
  const [role, setRole] = useState<ProjectAccessRole>('reader');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [input]);

  const hasQuery = query.trim().length > 0;
  const panelOpen = open && !disabled;

  useEffect(() => {
    if (!panelOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!blockRef.current || blockRef.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [panelOpen]);

  useEffect(() => {
    if (!panelOpen) {
      setGroups([]);
      setMembers([]);
      setGroupsLoading(false);
      setMembersLoading(false);
      return;
    }
    let cancelled = false;
    setGroupsLoading(true);
    setMembersLoading(true);
    setFailed(false);
    void fetchPermissionGroups(projectId, query)
      .then((result) => {
        if (cancelled) return;
        setGroups(result.groups);
        setGroupsTruncated(result.truncated);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setGroupsLoading(false);
      });
    void fetchPermissionMembers(projectId, query)
      .then((result) => {
        if (!cancelled) setMembers(result);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setMembersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [panelOpen, projectId, query]);

  const tree = useMemo(() => buildGroupTree(groups), [groups]);
  const selectedGroupIds = useMemo(() => new Set(selectedGroups.keys()), [selectedGroups]);
  const addedGroupIds = useMemo(
    () => new Set(groups.filter((group) => existingIds.has('group:' + group.id)).map((group) => group.id)),
    [existingIds, groups],
  );

  const groupLabel = (group: NextorePermissionGroup) =>
    group.name.trim() || t('nextorePermissions.group');
  const memberLabel = (member: NextorePermissionMember) =>
    member.fullName.trim() || member.login.trim() || t('nextorePermissions.member');

  const selectedCount = selectedGroups.size + selectedMembers.size;

  function toggleGroup(group: NextorePermissionGroup): void {
    if (existingIds.has('group:' + group.id)) return;
    setSelectedGroups((current) => {
      const next = new Map(current);
      if (next.has(group.id)) next.delete(group.id);
      else next.set(group.id, group);
      return next;
    });
  }

  function toggleMember(member: NextorePermissionMember): void {
    if (existingIds.has('member:' + member.id)) return;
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

  function commit(): void {
    if (selectedCount === 0) return;
    onAdd(Array.from(selectedGroups.values()), Array.from(selectedMembers.values()), role);
    setSelectedGroups(new Map());
    setSelectedMembers(new Map());
    setInput('');
    setQuery('');
    setRole('reader');
    setOpen(false);
  }

  const newMembers = members.filter((member) => !existingIds.has('member:' + member.id));
  // The member endpoint stops at 50 without saying so, so a full page is the
  // only honest signal that the list was cut.
  const memberCapHit = members.length >= MEMBER_RESULT_CAP;

  return (
    <div className={styles.addBlock} ref={blockRef}>
      <div className={styles.addRow}>
        <span className={styles.addSearch}>
          <Input
            type="search"
            value={input}
            disabled={disabled}
            placeholder={t('nextorePermissions.addPlaceholder')}
            aria-label={t('nextorePermissions.addPlaceholder')}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? 'nextore-permission-results' : undefined}
            onFocus={() => setOpen(true)}
            onChange={(event) => {
              setInput(event.currentTarget.value);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && panelOpen) {
                // Escape closes the results first; the dialog stays open.
                event.preventDefault();
                event.stopPropagation();
                setInput('');
                setQuery('');
                setOpen(false);
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                commit();
              }
            }}
          />
        </span>
        <label className={styles.addRole}>
          <span className={styles.addRoleLabel}>{t('nextorePermissions.addAs')}</span>
          <select
            className={styles.roleSelect}
            value={role}
            disabled={disabled}
            onChange={(event) => setRole(event.currentTarget.value as ProjectAccessRole)}
          >
            {ROLE_CHOICES.map((choice) => (
              <option key={choice} value={choice}>{t(ROLE_LABELS[choice])}</option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          variant="primary"
          disabled={disabled || selectedCount === 0}
          onClick={commit}
        >
          {t('nextorePermissions.addAction')}
        </Button>
      </div>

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
      ) : null}

      {panelOpen ? (
        <div className={styles.results} id="nextore-permission-results">
          {/* People first: a typed name usually means a person, and the
              group list can be hundreds of rows long. */}
          <section aria-labelledby="nextore-permission-members">
            <h4 id="nextore-permission-members" className={styles.resultHeading}>
              {t('nextorePermissions.member')}
              {!membersLoading ? <span className={styles.resultCount}>{newMembers.length}</span> : null}
            </h4>
            {membersLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
            {!membersLoading && newMembers.length === 0 ? (
              <p className={styles.empty}>
                {hasQuery
                  ? t('nextorePermissions.noMemberMatch', { query: query.trim() })
                  : t('nextorePermissions.noMembers')}
              </p>
            ) : null}
            {memberCapHit ? (
              <p className={styles.resultNote}>
                {t('nextorePermissions.truncatedHint', { count: MEMBER_RESULT_CAP })}
              </p>
            ) : null}
            {newMembers.length > 0 ? (
              <ul className={styles.memberList}>
                {newMembers.map((member) => {
                  const label = memberLabel(member);
                  const checked = selectedMembers.has(member.id);
                  return (
                    <li key={member.id}>
                      <label className={styles.memberRow} data-selected={checked ? 'true' : undefined}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMember(member)}
                        />
                        <span className={styles.memberAvatar} aria-hidden>{initialsOf(label)}</span>
                        <span className={styles.memberText}>
                          <span><Highlight text={label} query={query} /></span>
                          <small>
                            {member.email
                              ? <Highlight text={member.email} query={query} />
                              : t('nextorePermissions.noEmail')}
                          </small>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
          <section aria-labelledby="nextore-permission-groups">
            <h4 id="nextore-permission-groups" className={styles.resultHeading}>
              {t('nextorePermissions.group')}
              {!groupsLoading ? <span className={styles.resultCount}>{groups.length}</span> : null}
            </h4>
            {/* NexTore treats a child group's members as members of its parent,
                so one tick on a group already covers the groups nested in it. */}
            <p className={styles.resultNote}>{t('nextorePermissions.groupIncludesChildren')}</p>
            {groupsTruncated ? (
              <p className={styles.resultNote}>
                {t('nextorePermissions.truncatedHint', { count: GROUP_RESULT_CAP })}
              </p>
            ) : null}
            {groupsLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
            {!groupsLoading && tree.length === 0 ? (
              <p className={styles.empty}>{t('nextorePermissions.noGroups')}</p>
            ) : null}
            {tree.length > 0 ? (
              <ul
                className={styles.tree}
                role="tree"
                aria-label={t('nextorePermissions.group')}
                aria-multiselectable="true"
                onKeyDown={onTreeKeyDown}
              >
                {tree.map((node) => (
                  <GroupTreeNode
                    key={node.id}
                    node={node}
                    level={0}
                    selected={selectedGroupIds}
                    disabledIds={addedGroupIds}
                    query={query}
                    onToggle={toggleGroup}
                    t={t}
                  />
                ))}
              </ul>
            ) : null}
          </section>
          {failed ? <p className={styles.error} role="alert">{t('nextorePermissions.loadFailed')}</p> : null}
        </div>
      ) : null}
    </div>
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
  // The grants as loaded, kept so each row can say New/Changed and so Save can
  // tell whether there is anything to write at all.
  const [originalRows, setOriginalRows] = useState<NextoreProjectPermissionItem[]>([]);
  const [inheritedRows, setInheritedRows] = useState<NextoreProjectPermissionItem[]>([]);
  const [isInherit, setIsInherit] = useState(true);
  const [originalInherit, setOriginalInherit] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Closing with unsaved changes asks first. The question stays inside the
  // sheet: a native confirm() would hand the browser a second, differently
  // styled dialog on top of this one.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusToCancel = useRef(false);
  const [lastRemoved, setLastRemoved] = useState<{
    row: NextoreProjectPermissionItem;
    index: number;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchProjectPermissions(projectId);
      setSnapshot(next);
      setCustomRows(next.customized);
      setOriginalRows(next.customized);
      setInheritedRows(next.inherited);
      setIsInherit(next.isInherit);
      setOriginalInherit(next.isInherit);
      setLastRemoved(null);
    } catch {
      setError(t('nextorePermissions.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [projectId, t]);

  useEffect(() => {
    if (!open) return;
    setSaved(false);
    setLastRemoved(null);
    void load();
  }, [open, load]);

  const originalMap = useMemo(
    () => new Map(originalRows.map((row) => [rowKey(row), row])),
    [originalRows],
  );

  function changeRole(index: number, role: ProjectAccessRole): void {
    setSaved(false);
    setCustomRows((current) => current.map((row, rowIndex) => (
      rowIndex === index ? { ...row, rights: rightsForRole(role) } : row
    )));
  }

  function removeRow(index: number): void {
    setSaved(false);
    setCustomRows((current) => {
      const row = current[index];
      if (!row) return current;
      setLastRemoved({ row, index });
      return current.filter((_, rowIndex) => rowIndex !== index);
    });
  }

  function undoRemove(): void {
    const pending = lastRemoved;
    if (!pending) return;
    setSaved(false);
    setCustomRows((current) => {
      const next = [...current];
      next.splice(Math.min(pending.index, next.length), 0, pending.row);
      return next;
    });
    setLastRemoved(null);
  }

  function addPeople(
    groups: NextorePermissionGroup[],
    members: NextorePermissionMember[],
    role: ProjectAccessRole,
  ): void {
    setSaved(false);
    setLastRemoved(null);
    setCustomRows((current) => {
      const seen = new Set(current.map(rowKey));
      const next = [...current];
      const rights = (): NextoreProjectPermissionRights => rightsForRole(role);
      for (const group of groups) {
        const key = 'group:' + group.id;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({
          recordId: group.id,
          recordType: 'group',
          name: group.name,
          inherited: false,
          rights: rights(),
        });
      }
      for (const member of members) {
        const key = 'member:' + member.id;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({
          recordId: member.id,
          recordType: 'member',
          name: member.fullName || member.login || '',
          inherited: false,
          rights: rights(),
        });
      }
      return next;
    });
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

  // One number that matches what the list shows: added rows, rows whose role
  // moved, rows that were removed, plus the workspace switch when it moved.
  const rowChanges = useMemo(() => {
    const currentKeys = new Set(customRows.map(rowKey));
    let count = 0;
    for (const row of customRows) {
      const before = originalMap.get(rowKey(row));
      if (!before) count += 1;
      else if (roleForRights(before.rights) !== roleForRights(row.rights)) count += 1;
    }
    for (const row of originalRows) {
      if (!currentKeys.has(rowKey(row))) count += 1;
    }
    return count;
  }, [customRows, originalMap, originalRows]);
  const inheritChanged = isInherit !== originalInherit;
  const changeCount = rowChanges + (inheritChanged ? 1 : 0);
  const dirty = changeCount > 0;

  // Editing again answers the question by itself: the strip goes away and the
  // footer returns to its normal state.
  useEffect(() => {
    setConfirmDiscard(false);
  }, [changeCount]);

  // Focus lands on the safe answer, and the question is its description so a
  // screen reader announces why the sheet did not close.
  const discardHintId = useId();
  useEffect(() => {
    if (confirmDiscard) keepEditingRef.current?.focus();
    else if (returnFocusToCancel.current) {
      // The question replaced the Cancel button; without this the answer that
      // dismisses it drops focus on the document and the next Tab starts over.
      returnFocusToCancel.current = false;
      cancelRef.current?.focus();
    }
  }, [confirmDiscard]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty) {
      // A second attempt backs out of the question instead of asking again.
      if (confirmDiscard) returnFocusToCancel.current = true;
      setConfirmDiscard(!confirmDiscard);
      return;
    }
    onClose();
  }, [confirmDiscard, dirty, onClose, saving]);

  async function save(): Promise<void> {
    if (!canEdit || !hasManager || hasCustomRole || saving || !dirty) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    setLastRemoved(null);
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
      setOriginalRows(customRows);
      setOriginalInherit(isInherit);
      // A successful write is the product result; a failed refresh must not
      // relabel it as a failed save. The next open loads the canonical state.
      try {
        const next = await fetchProjectPermissions(projectId);
        setSnapshot(next);
        setCustomRows(next.customized);
        setOriginalRows(next.customized);
        setInheritedRows(next.inherited);
        setIsInherit(next.isInherit);
        setOriginalInherit(next.isInherit);
      } catch {
        // Keep the confirmed save state; the drawer can be reopened to refresh.
      }
    } catch {
      setError(t('nextorePermissions.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const existingIds = useMemo(
    () => new Set(visibleRows.map(rowKey)),
    [visibleRows],
  );

  if (!open) return null;

  return (
    <Dialog
      className={styles.dialog}
      ariaLabelledBy={titleId}
      onClose={requestClose}
      closeOnBackdrop={!saving}
      closeOnEscape={!saving}
      data-testid="nextore-project-permissions"
    >
      <div className={styles.header}>
        <div>
          <h2 id={titleId} className={styles.title}>{t('nextorePermissions.title')}</h2>
          <p className={styles.description}>{t('nextorePermissions.description')}</p>
        </div>
        <button type="button" className={styles.close} onClick={requestClose} disabled={saving} aria-label={t('common.close')}>
          <Icon name="close" size={16} />
        </button>
      </div>

      {/* The add control sits outside the scrolling body: with a long access
          list the administrator can always add someone without scrolling back
          up, and its result panel never fights a second scrollbar. */}
      {snapshot && canEdit ? (
        <div className={styles.toolbar}>
          <AddPeopleRow
            projectId={projectId}
            existingIds={existingIds}
            disabled={saving}
            t={t}
            onAdd={addPeople}
          />
        </div>
      ) : null}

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

          {/* Widest impact first: turning this on opens the project to everyone
              who can already open the workspace, which is broader than any one
              row below. */}
          <section className={styles.generalAccess}>
            <h3 className={styles.sectionTitle}>{t('nextorePermissions.generalAccess')}</h3>
            <div className={styles.accessRow}>
              <label className={styles.accessLabel}>
                <input
                  type="checkbox"
                  role="switch"
                  checked={isInherit}
                  disabled={!canEdit}
                  aria-describedby="nextore-permissions-inherit-hint"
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
            </div>
          </section>

          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>{t('nextorePermissions.projectAccess')}</h3>
            <PermissionRoleList
              rows={visibleRows}
              readOnly={!canEdit}
              emptyLabel={t('nextorePermissions.noCustom')}
              caption={t('nextorePermissions.projectAccess')}
              t={t}
              original={originalMap}
              onRoleChange={canEdit ? changeRole : undefined}
              onRemove={canEdit ? removeRow : undefined}
            />
            {lastRemoved ? (
              <p className={styles.removedNotice} role="status">
                {t('nextorePermissions.removedNotice', {
                  name: lastRemoved.row.name.trim() || t('nextorePermissions.member'),
                })}
                <button type="button" className={styles.undo} onClick={undoRemove}>
                  {t('nextorePermissions.undo')}
                </button>
              </p>
            ) : null}
            {hasCustomRole ? (
              <p className={styles.warning}>{t('nextorePermissions.customRoleBlocked')}</p>
            ) : null}
            {!hasManager ? <p className={styles.warning}>{t('nextorePermissions.managerRequired')}</p> : null}
          </section>

          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          {saved ? <p className={styles.saved} role="status">{t('nextorePermissions.saved')}</p> : null}
        </div>
      ) : null}

      <div className={styles.footer}>
        {confirmDiscard ? (
          <>
            {/* Same slot the change count occupies, so asking the question
                does not move the buttons the pointer is resting on. */}
            <span className={styles.count} id={discardHintId}>
              {t('nextorePermissions.discardConfirm')}
            </span>
            <Button type="button" className={styles.discard} onClick={onClose}>
              {t('nextorePermissions.discardAction')}
            </Button>
            <Button
              ref={keepEditingRef}
              type="button"
              aria-describedby={discardHintId}
              onClick={() => {
                returnFocusToCancel.current = true;
                setConfirmDiscard(false);
              }}
            >
              {t('nextorePermissions.keepEditing')}
            </Button>
          </>
        ) : (
          <>
            <span className={styles.count}>
              {dirty
                ? t('nextorePermissions.unsavedChanges', { count: changeCount })
                : t('nextorePermissions.noChanges')}
            </span>
            <Button ref={cancelRef} type="button" onClick={requestClose} disabled={saving}>
              {t('common.cancel')}
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="primary"
          disabled={!canEdit || !hasManager || hasCustomRole || saving || loading || !dirty}
          onClick={() => { void save(); }}
        >
          {saving ? t('nextorePermissions.saving') : t('common.save')}
        </Button>
      </div>
    </Dialog>
  );
}

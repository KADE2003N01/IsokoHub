// The approved action icons (Lucide), in ONE place. Each kind has a fixed meaning:
//   delete  = erase permanently (or anonymise, for people with records)
//   remove  = take a PERSON out of something (e.g. a staff member out of a business)
//   removeItem = take a listing or a document off (not a person)
//   archive / unarchive = put away and bring back, nothing erased
//   suspend / restore   = block sign-in and allow it again (people)
//   restoreItem         = put a removed listing back
// A kind without an approved icon (e.g. "Publish") is shown with text, never a guessed icon.
import { Eye, Settings2, Pencil, Trash2, UserMinus, Archive, ArchiveRestore, X, MailPlus, Files, UserRoundX, UserRoundCheck, Ellipsis } from "lucide-vue-next";

export const ACTIONS = {
  details: { icon: Eye, label: "Details" },
  manage: { icon: Settings2, label: "Manage" },
  edit: { icon: Pencil, label: "Edit" },
  delete: { icon: Trash2, label: "Delete", danger: true },
  remove: { icon: UserMinus, label: "Remove", danger: true },
  removeItem: { icon: Trash2, label: "Remove", danger: true },
  archive: { icon: Archive, label: "Archive" },
  unarchive: { icon: ArchiveRestore, label: "Unarchive" },
  close: { icon: X, label: "Close" },
  invite: { icon: MailPlus, label: "Invite candidate" },
  documents: { icon: Files, label: "Documents" },
  suspend: { icon: UserRoundX, label: "Suspend", danger: true },
  restore: { icon: UserRoundCheck, label: "Restore" },
  restoreItem: { icon: ArchiveRestore, label: "Restore" },
  more: { icon: Ellipsis, label: "More actions" },
};

/** { icon, label, danger } for an action; `a` may override label/danger/icon. Unknown kinds: text only. */
export function actionLook(a) {
  const base = ACTIONS[a.kind] || {};
  return { icon: a.icon === null ? null : a.icon || base.icon || null, label: a.label || base.label || a.kind, danger: a.danger ?? !!base.danger };
}

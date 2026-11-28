import {
  AppWindow,
  BookOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock3,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderTree,
  Hash,
  History,
  Layers,
  Link2,
  ListTree,
  MoreHorizontal,
  Network,
  PanelLeft,
  PencilLine,
  RotateCcw,
  Search,
  Settings2,
  Star,
  StarOff,
  Trash2,
  X,
} from 'lucide-react';

/**
 * Canonical semantic icon registry for Nolora.
 * Every shared action/concept across the app maps to one consistent Lucide icon here.
 */
export const AllNotesIcon = Layers;
export const RecentNotesIcon = Clock3;
export const FavoriteIcon = Star;
export const UnfavoriteIcon = StarOff;
export const FileTreeIcon = FolderTree;
export const SidebarIcon = PanelLeft;

export const NoteIcon = FileText;
export const NewNoteIcon = FilePlus2;
export const FolderIcon = Folder;
export const FolderOpenIcon = FolderOpen;
export const NewFolderIcon = FolderPlus;
export const MoveFolderIcon = FolderInput;
export const RevealIcon = ExternalLink;

export const TagIcon = Hash;
export const GraphIcon = Network;
export const SearchIcon = Search;
export const SettingsIcon = Settings2;

export const ReadModeIcon = BookOpen;
export const EditIcon = PencilLine;
export const RenameIcon = PencilLine;
export const RestoreIcon = RotateCcw;
export const HistoryIcon = History;
export const CopyIcon = Copy;
export const LinkIcon = Link2;
export const OutlineIcon = ListTree;
export const TrashIcon = Trash2;
export const NewTabIcon = AppWindow;
export const MoreIcon = MoreHorizontal;
export const CloseIcon = X;

export const CollapseAllIcon = ChevronsDownUp;
export const ExpandAllIcon = ChevronsUpDown;

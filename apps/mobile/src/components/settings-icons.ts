import {
    Bell,
    Building2,
    CircleUser,
    Code,
    Globe,
    KeyRound,
    Link,
    Palette,
    Phone,
    PhoneForwarded,
    Plug,
    ShieldCheck,
    Trash2,
    User,
    Voicemail,
    type LucideIcon,
} from 'lucide-react-native';
import type { SettingsIconKey } from '@vox-pop/shared/types/settings';

/**
 * Icon-key → component map, the mobile half of the pair.
 *
 * `apps/web` keeps the identical map over `lucide-react`. The two packages
 * export the same *names* but different component types (SVG DOM vs
 * react-native-svg), which is exactly why `SettingsIconKey` is a string key in
 * `@vox-pop/shared` rather than a component: descriptors stay renderer-free,
 * and each app resolves the key with its own package.
 *
 * Exhaustive by type — adding a key to `SettingsIconKeySchema` without adding it
 * here is a compile error on this side too.
 */
export const SETTINGS_ICONS: Record<SettingsIconKey, LucideIcon> = {
    user: User,
    'phone-forwarded': PhoneForwarded,
    'shield-check': ShieldCheck,
    voicemail: Voicemail,
    bell: Bell,
    building: Building2,
    globe: Globe,
    link: Link,
    phone: Phone,
    trash: Trash2,
    key: KeyRound,
    'circle-user': CircleUser,
    code: Code,
    palette: Palette,
    plug: Plug,
};

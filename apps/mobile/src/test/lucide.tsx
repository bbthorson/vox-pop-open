/**
 * Test stand-in for `lucide-react-native` (which draws through react-native-svg).
 * Every icon resolves to an empty `<svg>` carrying its name, so a test can still
 * find "the share icon" if it needs to.
 *
 * Named exports cannot be generated dynamically, so each icon the app uses is
 * listed. `harness.screen.test.tsx` fails when a screen imports one that is
 * missing here, instead of leaving a baffling "element type is invalid".
 */
import React from 'react';

const icon = (name: string) => {
    const Icon = () => React.createElement('svg', { 'data-icon': name });
    Icon.displayName = name;
    return Icon;
};

export const AlertCircle = icon('AlertCircle');
export const AlertTriangle = icon('AlertTriangle');
export const Archive = icon('Archive');
export const ArrowDown = icon('ArrowDown');
export const ArrowRight = icon('ArrowRight');
export const ArrowUp = icon('ArrowUp');
export const Bell = icon('Bell');
export const BookUser = icon('BookUser');
export const Building2 = icon('Building2');
export const Calendar = icon('Calendar');
export const Camera = icon('Camera');
export const Check = icon('Check');
export const CheckCircle = icon('CheckCircle');
export const CheckCircle2 = icon('CheckCircle2');
export const CircleUser = icon('CircleUser');
export const ChevronDown = icon('ChevronDown');
export const ChevronRight = icon('ChevronRight');
export const Clock = icon('Clock');
export const CloudOff = icon('CloudOff');
export const Code = icon('Code');
export const Code2 = icon('Code2');
export const Copy = icon('Copy');
export const Download = icon('Download');
export const ExternalLink = icon('ExternalLink');
export const Frown = icon('Frown');
export const GitMerge = icon('GitMerge');
export const Globe = icon('Globe');
export const Inbox = icon('Inbox');
export const Info = icon('Info');
export const KeyRound = icon('KeyRound');
export const Link = icon('Link');
export const Lock = icon('Lock');
export const LogOut = icon('LogOut');
export const Mail = icon('Mail');
export const MailOpen = icon('MailOpen');
export const Meh = icon('Meh');
export const MessageSquare = icon('MessageSquare');
export const MessageSquareQuote = icon('MessageSquareQuote');
export const MessageSquareText = icon('MessageSquareText');
export const Mic = icon('Mic');
export const MicOff = icon('MicOff');
export const MoreVertical = icon('MoreVertical');
export const Palette = icon('Palette');
export const Pause = icon('Pause');
export const Phone = icon('Phone');
export const PhoneForwarded = icon('PhoneForwarded');
export const Play = icon('Play');
export const Plug = icon('Plug');
export const Plus = icon('Plus');
export const RefreshCw = icon('RefreshCw');
export const RotateCcw = icon('RotateCcw');
export const Search = icon('Search');
export const Settings = icon('Settings');
export const Share2 = icon('Share2');
export const Shield = icon('Shield');
export const ShieldCheck = icon('ShieldCheck');
export const Smile = icon('Smile');
export const Square = icon('Square');
export const Trash2 = icon('Trash2');
export const User = icon('User');
export const UserCircle = icon('UserCircle');
export const Users = icon('Users');
export const Voicemail = icon('Voicemail');
export const X = icon('X');

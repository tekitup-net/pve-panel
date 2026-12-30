// Words that the list of servers and the page of a server say.

import { t } from '../../shared/lang.ts';

/** The systems by the type Proxmox gives them, or by the distribution when we know it. */
export const OS_NAMES: Record<string, string> = {
  l26: 'Linux', l24: 'Linux 2.4', win11: 'Windows 11 / 2022+', win10: 'Windows 10 / 2016–2019',
  win8: 'Windows 8 / 2012', win7: 'Windows 7 / 2008 R2', other: t('Other'),
  debian: 'Debian', ubuntu: 'Ubuntu', centos: 'CentOS', alpine: 'Alpine', fedora: 'Fedora',
  archlinux: 'Arch Linux', rocky: 'Rocky Linux', almalinux: 'AlmaLinux', opensuse: 'openSUSE', nixos: 'NixOS',
};

/** The sizes of memory to choose from. */
export const MEMORY_STEPS_MB = [512, 1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536, 98304, 131072];

export const coresOf = (n: number) => (n === 1 ? t('1 core') : t('{n} cores', { n }));
export const gbOf = (mb: number) => t('{n} GB', { n: +(mb / 1024).toFixed(1) });

interface State { state: string; status: string }
const STATE_TEXT: Record<string, string> = { creating: t('Setting up…'), deleting: t('Deleting…'), failed: t('Setup failed'), suspended: t('Suspended') };

/** 'running' | 'stopped' | 'busy' | 'failed': the colour of the pill. `busy`: an action of the person is still running. */
export function statusOf(vm: State, busy: boolean) {
  if (vm.state === 'failed' || vm.state === 'suspended') return 'failed';
  if (vm.state !== 'ready' || busy) return 'busy';
  return vm.status === 'running' ? 'running' : 'stopped';
}
export const statusWord = (vm: State, busy: boolean) => STATE_TEXT[vm.state]
  ?? (busy ? t('Working…') : vm.status === 'running' ? t('Running') : t('Stopped'));

# Alpine LVM: Grow Root LV After Enlarging the Virtual Disk

## Context

A host VM disk was grown at the hypervisor (32 GiB → 48 GiB on the same
`/dev/sda`). The added space is unusable until three layers are grown in
order: the partition (`sda2`), the LVM physical volume/VG, and the logical
volume + ext4 filesystem. Alpine's BusyBox userland ships none of the
needed tools by default: `fdisk` is the BusyBox applet, and `sfdisk`,
`partx`, `parted`, and `resize2fs` are all absent.

## Problem

On `ai-engkit-63` (Alpine 3.24, VG `vg0` with `lv_root` ext4 `/` and
`lv_swap`), after the hypervisor resize the kernel saw the new disk size
(`dmesg`: `detected capacity change`) but `sda2` still ended at the old
boundary, so `pvresize` alone would have found nothing to grow. The 5 GiB
disk-headroom gate of `upgrade.sh --to-v2` also cannot be trusted on its
own: the switch needs pre-stop backup + serialized volume copies + image
pull on top of each other (measured ≈ 8.6 GiB needed on a host whose
`opencode-data` volume alone is 3.4 GiB), so an 8 GiB "ok" can still fail
with ENOSPC during the pull.

## Solution

Install the tools once, back up the partition table, then grow each layer
in order. No reboot and no downtime: growing a partition end (same start
sector) updates the kernel table in place, and ext4 grows online.

```bash
apk add --no-cache parted e2fsprogs-extra util-linux
# e2fsprogs-extra provides resize2fs on Alpine; util-linux provides
# sfdisk/partx; parted provides resizepart.

# Backup first (partition dump + raw head of disk for MBR recovery)
sfdisk --dump /dev/sda > /root/sda-parttable-before-expand.txt
dd if=/dev/sda of=/root/sda-head-1m-before-expand.bin bs=1M count=1

parted -s /dev/sda resizepart 2 100%   # same start, end at disk end, type 8e preserved
partx -u /dev/sda                      # only if /proc/partitions still shows the old size

pvresize /dev/sda2
lvextend -l +100%FREE /dev/vg0/lv_root
resize2fs /dev/vg0/lv_root             # online ext4 grow; needs e2fsprogs-extra
df -h /
```

Notes:

- Keep the partition start sector unchanged (`resizepart` to `100%` does);
  shrinking or moving a start sector on a mounted root PV is a different,
  destructive operation.
- `vg0` had `VFree 0` before and the swap LV occupies 3.86 GiB of the VG.
  `+100%FREE` therefore gives the root only the newly added capacity;
  reclaiming swap space is a separate, riskier change — do not fold it
  into a disk expansion.
- The daily DB-maintenance backups (`backups/db-maintenance`, ~1.1 GiB
  each on this host) refill freed space at one copy per day unless the
  Admin retention policy cutoff is lowered from 30 days.

## Evidence

On `ai-engkit-63` (2026-12-19): `sda` 67108864 → 100663296 sectors;
`sda2` 66492416 → 100046848 sectors (kernel `/proc/partitions` updated
without reboot); VG 31.70 GiB → 47.70 GiB (`VFree 16.00g` after
`pvresize`); `lv_root` 27.84 GiB → 43.84 GiB; `resize2fs` online grow
reported `11493376 (4k) blocks`; `df -h /` went from 27.2G/11.2G avail to
43.0G/26.3G avail (57% → 36% used) with both containers healthy throughout.

## Tags

`lvm` `alpine` `disk-expansion` `pvresize` `lvextend` `resize2fs` `enospc`

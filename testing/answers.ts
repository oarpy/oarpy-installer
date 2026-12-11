// Respuestas de ejemplo validas para los tests del modo headless.
export const GOOD = {
  language: "es_AR.UTF-8",
  keymap: "la-latin1",
  timezone: "America/Argentina/Buenos_Aires",
  disk: "/dev/vda",
  partitionMode: "wipe",
  luks: false,
  bootloader: "systemd-boot",
  username: "ana",
  hostname: "oarpy-vm",
  password: "claveDePrueba123",
  flavor: "cachyos",
  cpuLevel: "auto",
  extraPackages: [],
  kernelParams: ["console=ttyS0,115200"],
  chrootCommand: "touch /root/oarpy-chroot-ok",
}

# shellcheck shell=bash
# Respuestas para el modo headless (--answers <archivo.json>): esquema estricto (claves desconocidas =
# error) y paso al estado S_*. Los valores se interpolan en comandos de shell, asi que ademas de los
# validadores del asistente (state_validate) se acotan los formatos.

# Programa jq que devuelve la lista de errores del JSON de respuestas.
ANSWERS_ERRORS_JQ='
def required: ["language", "keymap", "timezone", "username", "hostname", "password", "flavor"]
  + (if .partitionMode == "manual" then ["esp", "root"] else ["disk"] end);
def optional: ["partitionMode", "disk", "esp", "root", "home", "formatEsp", "formatHome", "luks", "bootloader",
  "cpuLevel", "extraPackages", "kernelParams", "chrootCommand"];
def device: "^/dev/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$";
def formats: [
  ["language", "^[a-z]{2,3}_[A-Z]{2}\\.[A-Za-z0-9-]+$", "con formato es_AR.UTF-8"],
  ["keymap", "^[A-Za-z0-9._-]+$", "solo letras, números, punto, guion y guion bajo"],
  ["timezone", "^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)*$", "con formato Region/Ciudad"],
  ["disk", device, "con formato /dev/vda"],
  ["esp", device, "con formato /dev/vda1"],
  ["root", device, "con formato /dev/vda2"],
  ["home", device, "con formato /dev/vdb1"]
];
def boolean($key): if has($key) and (.[$key] | type) != "boolean" then "\"\($key)\" debe ser true o false" else empty end;
def oneof($key; $values):
  .[$key] as $v
  | if has($key) and (($v | type) != "string" or ($values | index([$v]) | not))
    then "\"\($key)\" debe ser uno de: \($values | join(", "))" else empty end;
def list($key; $re; $what):
  if has($key) | not then empty
  elif (.[$key] | type) != "array" or (.[$key] | all(.[]; type == "string") | not) then "\"\($key)\" debe ser una lista de textos"
  else .[$key][] | select(test($re) | not) | "\"\($key)\" tiene un \($what) inválido: \(tojson)" end;
if type != "object" then ["las respuestas deben ser un objeto JSON"] else
  . as $a
  | [ (keys_unsorted[] as $k | select(($a | required + optional) | index([$k]) | not) | "clave desconocida: \"\($k)\""),
      (($a | required[]) as $k | if $a | has($k) | not then "falta la clave \"\($k)\""
                          elif ($a[$k] | type) != "string" or $a[$k] == "" then "\"\($k)\" debe ser un texto no vacío"
                          else empty end),
      (formats[] as [$k, $re, $hint] | select(($a[$k] | type) == "string" and $a[$k] != "" and ($a[$k] | test($re) | not))
        | "\"\($k)\" inválido (\($hint)): \($a[$k] | tojson)"),
      (if ($a.password | type) == "string" and ($a.password | test("[\r\n\u0000]")) then "\"password\" no puede tener saltos de línea ni NUL" else empty end),
      oneof("partitionMode"; ["wipe", "manual"]),
      (if ($a.partitionMode // "wipe") == "wipe" and (has("esp") or has("root") or has("formatEsp"))
        then "\"esp\", \"root\" y \"formatEsp\" solo se usan con \"partitionMode\": \"manual\"" else empty end),
      (if $a.partitionMode == "manual" and has("disk") then "\"disk\" solo se usa con \"partitionMode\": \"wipe\"" else empty end),
      boolean("formatEsp"), boolean("formatHome"),
      oneof("bootloader"; ["systemd-boot", "grub"]),
      oneof("cpuLevel"; ["auto", "v1", "v2", "v3", "v4", "znver4"]),
      (if has("luks") and ($a.luks | type) != "boolean" then "\"luks\" debe ser true o false" else empty end),
      list("extraPackages"; "^[a-z0-9@._+][a-z0-9@._+-]*$"; "nombre de paquete"),
      list("kernelParams"; "^[A-Za-z0-9._,=:/@+-]+$"; "parámetro"),
      (if has("chrootCommand") and ((($a.chrootCommand | type) != "string") or $a.chrootCommand == "" or ($a.chrootCommand | test("\u0000")))
        then "\"chrootCommand\" debe ser un texto no vacío" else empty end)
    ]
end'

# Valida y carga las respuestas en variables A_*. Si son invalidas deja los errores en ANSWERS_ERRORS
# y devuelve 1. La contraseña solo pasa por la tuberia de jq (nunca por argv).
answers_parse() {
  local file=$1 out
  ANSWERS_ERRORS=()
  if ! out=$(jq -r "$ANSWERS_ERRORS_JQ | .[]" "$file" 2>&1); then
    ANSWERS_ERRORS=("JSON inválido: ${out//$'\n'/ }")
    return 1
  fi
  if [[ -n $out ]]; then
    mapfile -t ANSWERS_ERRORS <<<"$out"
    return 1
  fi
  A_LANGUAGE=$(jq -r '.language' "$file")
  A_KEYMAP=$(jq -r '.keymap' "$file")
  A_TIMEZONE=$(jq -r '.timezone' "$file")
  A_DISK=$(jq -r '.disk // ""' "$file")
  A_PARTITION_MODE=$(jq -r '.partitionMode // "wipe"' "$file")
  A_ESP=$(jq -r '.esp // ""' "$file")
  A_ROOT=$(jq -r '.root // ""' "$file")
  A_HOME=$(jq -r '.home // ""' "$file")
  A_FORMAT_ESP=$(jq -r 'if .formatEsp == false then 0 else 1 end' "$file")
  A_FORMAT_HOME=$(jq -r 'if .formatHome == false then 0 else 1 end' "$file")
  A_LUKS=$(jq -r 'if .luks == true then 1 else 0 end' "$file")
  A_BOOTLOADER=$(jq -r '.bootloader // "systemd-boot"' "$file")
  A_USERNAME=$(jq -r '.username' "$file")
  A_HOSTNAME=$(jq -r '.hostname' "$file")
  A_PASSWORD=$(jq -j '.password' "$file"; printf x)
  A_PASSWORD=${A_PASSWORD%x}
  A_FLAVOR=$(jq -r '.flavor' "$file")
  A_CPU_LEVEL=$(jq -r '.cpuLevel // "auto"' "$file")
  mapfile -t A_EXTRA < <(jq -r '(.extraPackages // [])[]' "$file")
  mapfile -t A_KERNEL_PARAMS < <(jq -r '(.kernelParams // [])[]' "$file")
  A_HAS_CHROOT_COMMAND=$(jq -r 'if has("chrootCommand") then 1 else 0 end' "$file")
  A_CHROOT_COMMAND=""
  if ((A_HAS_CHROOT_COMMAND)); then
    A_CHROOT_COMMAND=$(jq -j '.chrootCommand' "$file"; printf x)
    A_CHROOT_COMMAND=${A_CHROOT_COMMAND%x}
  fi
  return 0
}

# Construye el estado desde A_* y lo valida con los mismos validadores del asistente.
# Necesita CPU_LEVEL/CPU_VENDOR/CPU_DETECTED (cpu_detect). Si falla deja los errores en ANSWERS_ERRORS.
answers_to_state() {
  local ids
  ANSWERS_ERRORS=()
  if ! ids=$(flavors_list); then
    ANSWERS_ERRORS=("hay perfiles de flavor inválidos en $OARPY_FLAVORS_DIR")
    return 1
  fi
  local -a known
  mapfile -t known <<<"$ids"
  if ! contains "$A_FLAVOR" "${known[@]}"; then
    ANSWERS_ERRORS=("flavor desconocido: \"$A_FLAVOR\" (disponibles: $(join_by ", " "${known[@]}"))")
    return 1
  fi
  state_init "$CPU_LEVEL" "$CPU_VENDOR" "$CPU_DETECTED" "$A_DISK"
  S_LOCALE=$A_LANGUAGE
  S_KEYMAP=$A_KEYMAP
  S_TIMEZONE=$A_TIMEZONE
  S_PARTITION_MODE=$A_PARTITION_MODE
  S_ESP=$A_ESP
  S_ROOT=$A_ROOT
  S_HOME=$A_HOME
  S_FORMAT_ESP=$A_FORMAT_ESP
  S_FORMAT_HOME=$A_FORMAT_HOME
  S_LUKS=$A_LUKS
  S_BOOTLOADER=$A_BOOTLOADER
  S_USERNAME=$A_USERNAME
  S_HOSTNAME=$A_HOSTNAME
  S_PASSWORD=$A_PASSWORD
  S_PASSWORD_CONFIRM=$A_PASSWORD
  S_FLAVOR=$A_FLAVOR
  if [[ $A_CPU_LEVEL == auto ]]; then S_CPU_LEVEL=$CPU_LEVEL; else S_CPU_LEVEL=$A_CPU_LEVEL; fi
  # Headless: solo lo obligatorio mas lo que pida extraPackages (la TUI preselecciona base-devel y headers).
  S_OPTIONAL=()
  S_EXTRA=("${A_EXTRA[@]}")
  S_KERNEL_PARAMS=("${A_KERNEL_PARAMS[@]}")
  if ! flavor_load "$S_FLAVOR"; then
    ANSWERS_ERRORS=("no se pudo cargar el flavor $S_FLAVOR")
    return 1
  fi
  local step problem
  for step in "$STEP_DISK" "$STEP_USER" "$STEP_REPOS"; do
    problem=$(state_validate "$step")
    [[ -n $problem ]] && ANSWERS_ERRORS+=("$problem")
  done
  ((${#ANSWERS_ERRORS[@]} == 0))
}

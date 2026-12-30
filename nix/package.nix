# A Pi-Bolt release as a Nix package: the archive nix/release.json names (scripts/update-nix.sh writes it), unpacked.
{
  lib,
  stdenv,
  stdenvNoCC,
  fetchurl,
  libxcb,
  patchelf,
  python3Minimal,
  # The build: "default", "jit" (extensions loaded at run time are JIT-compiled) or, on x86-64, "baseline" (no AVX2 needed).
  variant ? "default",
}:
let
  release = lib.importJSON ./release.json;
  inherit (stdenvNoCC.hostPlatform) system isLinux;
  archive =
    release.archives.${system}.${variant}
      or (throw "pi-bolt: release ${release.version} has no ${variant} build for ${system}");
in
stdenvNoCC.mkDerivation {
  pname = if variant == "default" then "pi-bolt" else "pi-bolt-${variant}";
  inherit (release) version;

  src = fetchurl {
    url = "https://github.com/opensec-git/Pi-Bolt/releases/download/${release.tag}/${archive.name}";
    inherit (archive) hash;
  };

  nativeBuildInputs = lib.optionals isLinux [
    patchelf
    python3Minimal
  ];

  dontConfigure = true;
  dontBuild = true;
  # The executable is an ahead-of-time compiled image whose parts must stay where they are, and on macOS it is signed: nothing
  # may strip or rewrite it.
  dontFixup = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/bin $out/libexec
    cp -R . $out/libexec/pi-bolt
    ln -s ../libexec/pi-bolt/pi $out/bin/pi-bolt
  ''
  # The loader's path is written into padding of the file. patchelf would make the file longer to fit it, and the compiled code
  # would then not load at the address it was linked for.
  + lib.optionalString isLinux ''
    python3 ${../scripts/lib/elf_interp_room.py} $out/libexec/pi-bolt/pi ${stdenv.cc.bintools.dynamicLinker}
    patchelf --set-rpath ${lib.makeLibraryPath [ libxcb ]} \
      $out/libexec/pi-bolt/native/linux/prebuilds/*/linux-platform-x11.node
  ''
  # pi-start reads ahead what a start needs of `pi` beside it, then starts it.
  + lib.optionalString (isLinux && variant == "default") ''
    ln -sf ../libexec/pi-bolt/pi-start $out/bin/pi-bolt
  ''
  + ''
    runHook postInstall
  '';

  doInstallCheck = stdenvNoCC.buildPlatform.canExecute stdenvNoCC.hostPlatform;
  installCheckPhase = ''
    runHook preInstallCheck
    said=$(HOME=$TMPDIR BUN_AOT_VERBOSE=1 $out/bin/pi-bolt --version 2>&1) || { echo "$said"; exit 1; }
    echo "$said"
    [[ $said == *"Pi-Bolt ${release.version},"* ]]
  ''
  # (The JIT build has bytecode instead of compiled code.)
  + lib.optionalString (variant != "jit") ''
    [[ $said == *"[aot] image: "* ]]
  ''
  + ''
    runHook postInstallCheck
  '';

  meta = {
    description = "Pi coding agent, compiled ahead of time to native code";
    homepage = "https://pi-bolt.opensec.in";
    changelog = "https://github.com/opensec-git/Pi-Bolt/releases/tag/${release.tag}";
    # (WebKit's files are LGPL or BSD: THIRD_PARTY_NOTICES.md.)
    license = with lib.licenses; [
      mit
      lgpl2Plus
      bsd2
    ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = lib.attrNames release.archives;
    mainProgram = "pi-bolt";
  };
}

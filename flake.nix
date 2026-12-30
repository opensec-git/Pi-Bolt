{
  description = "Pi-Bolt: the Pi coding agent, compiled ahead of time to native code";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      release = lib.importJSON ./nix/release.json;
      forEachSystem = lib.genAttrs (lib.attrNames release.archives);
    in
    {
      overlays.default = final: _prev: { pi-bolt = final.callPackage ./nix/package.nix { }; };

      # `default`, and the release's other builds for the system: `jit`, and on x86-64 `baseline` (CPUs without AVX2).
      packages = forEachSystem (
        system:
        lib.mapAttrs (
          variant: _: nixpkgs.legacyPackages.${system}.callPackage ./nix/package.nix { inherit variant; }
        ) release.archives.${system}
      );

      apps = forEachSystem (system: {
        default = {
          type = "app";
          program = lib.getExe self.packages.${system}.default;
          meta.description = "Start Pi-Bolt";
        };
      });

      # Each package starts its executable as it is built (installCheckPhase).
      checks = self.packages;
    };
}

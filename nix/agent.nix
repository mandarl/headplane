{buildGoModule}:
buildGoModule {
  pname = "hp_agent";
  version = (builtins.fromJSON (builtins.readFile ../package.json)).version;
  src = ../.;
  vendorHash = "sha256-WN9rr7BTtqpe/SEOClNTyh0n4oaOpOlax/UWCluAd34=";
  ldflags = ["-s" "-w"];
  env.CGO_ENABLED = 0;
}

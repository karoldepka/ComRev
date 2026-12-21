# Backend on a Linux VPS ($0 on Oracle Cloud Always Free)

Docker Compose runs the backend behind Caddy, which gets a free Let's Encrypt certificate.
The image is built on the server, natively for its CPU (ARM on Oracle), so there's no emulation.

## One-time: create the Oracle VM

1. Sign up at <https://signup.cloud.oracle.com>. Pick **US East (Ashburn)** as the home region,
   since it's close to the Neon DB and the home region can't be changed later. A card is needed
   for verification only.
2. **Compute → Instances → Create instance**
   - Image: **Canonical Ubuntu 24.04**
   - Shape: **Ampere → VM.Standard.A1.Flex**, 4 OCPU / 24 GB. That's the whole Always Free
     allowance; 2 OCPU / 12 GB works too.
   - Networking: create a new VCN with a public subnet, and assign a public IPv4.
   - SSH keys: upload your public key (for example `~/.ssh/id_ed25519.pub`).
   - If it says "Out of capacity", try another availability domain or retry later. This is common
     for A1 shapes.
3. Open the web ports: **Networking → Virtual cloud networks → (your VCN) → Security Lists →
   Default → Add Ingress Rules**: source `0.0.0.0/0`, TCP, destination ports `80,443`.
4. Optional, but avoids idle reclaim: Oracle may reclaim *idle* Always Free instances on
   free-tier accounts. Upgrading the account to Pay-As-You-Go keeps Always Free resources at $0
   and stops the reclaim.

If A1 is out of capacity everywhere, **VM.Standard.E2.1.Micro** (AMD, 1 GB RAM, also Always Free;
under *Specialty and previous generation*) works too. It's too small to compile Rust, so `deploy.sh`
builds the x86 image on your machine and streams it over SSH (automatic when the architectures
match), and `setup-host.sh` adds 2 GB of swap.

If the console's "assign public IPv4" toggle is disabled, assign one after creation: Instance →
Networking → primary VNIC → IP administration → ⋯ → Edit → Ephemeral public IP.

## Deploy (and every redeploy)

```bash
VPS_HOST=ubuntu@<public-ip> deploy/vps/deploy.sh
```

It prints the backend URL, `https://<ip-with-dashes>.sslip.io`. Use it for both
`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_GRPC_URL`. To use your own domain, point an A record at the
VM and pass `DOMAIN=api.example.com`.

## The tests' backend and database

The same deploy runs a second backend, `backend_test`, on `https://test.<ip-with-dashes>.sslip.io`
(`TEST_DOMAIN`), with its own Postgres (`postgres_test`: two databases, as the real setup has two),
reachable only on the server's internal network. The browser checks (`structable/e2e`) use it, so they
never touch the real data. Its password is made on the server once (`/opt/structable/test-db.password`)
and never leaves it. To try a backend on the tests' one first:

```bash
SERVICES="backend_test postgres_test" VPS_HOST=ubuntu@<public-ip> deploy/vps/deploy.sh
```

## Operate

```bash
ssh ubuntu@<ip> 'cd /opt/structable/src/deploy/vps && docker compose logs -f backend'
ssh ubuntu@<ip> 'cd /opt/structable/src/deploy/vps && docker compose restart backend'
```

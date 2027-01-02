# The scanner of .github/checks/image-holes.sh. Nothing builds this file: it names the scanner where
# Dependabot finds it, so that a new version arrives as a pull request.
#
# Why Grype, of Anchore:
# - Not Trivy. In March 2026 its releases and the tags of its actions were replaced with ones that
#   stole the keys of CI: github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23.
#   Nothing like it is known of Grype.
# - It is one program in an image of its own, and needs no action, no account and no key.
# - It works without a network, when it is handed the list of known holes. So it gets none, and
#   also a stolen version could send nothing away.
# To check the hash: docker buildx imagetools inspect ghcr.io/anchore/grype:<version>
# The same hash is on Docker Hub, as anchore/grype.
FROM ghcr.io/anchore/grype:v0.124.0@sha256:4a04a5aa499cf7b31034a7a64adc098d642ab35b76535db878503dfacf8e9a77

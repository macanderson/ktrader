# What a study finds: the tools of GitHub's ubuntu-latest that the workflow Study and the programs under notes/ use.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
# The upgrade, because the base is pinned and image.sh builds each week for the fixes of Ubuntu.
RUN apt-get -qq update && apt-get -qq upgrade -y && DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends \
    build-essential ca-certificates curl git jq libicu74 pipx procps python3 python3-venv sudo time tzdata unzip xz-utils zstd \
  && rm -rf /var/lib/apt/lists/*
ARG NODE RUNNER
RUN curl -fsSL "https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz" | tar -xJ -C /usr/local --strip-components=1
RUN useradd --create-home --shell /bin/bash --uid 1001 runner && echo "runner ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/runner
RUN mkdir /home/runner/runner && cd /home/runner/runner \
  && curl -fsSL "https://github.com/actions/runner/releases/download/v$RUNNER/actions-runner-linux-x64-$RUNNER.tar.gz" | tar -xz \
  && chown -R runner: /home/runner
COPY entry.sh /entry.sh
ENTRYPOINT ["/entry.sh"]

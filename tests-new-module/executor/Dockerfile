# Un servidor vacío de verdad para `executor.test.ts`: Ubuntu 24.04 con systemd y el Docker de docs/servidor-propio.md.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get -y install systemd systemd-sysv ca-certificates curl openssl iproute2 \
 && install -m 0755 -d /etc/apt/keyrings && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update && apt-get -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin \
 && systemctl enable docker && systemctl mask systemd-resolved systemd-networkd-wait-online systemd-sysctl systemd-modules-load systemd-udevd getty.target console-getty.service
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]

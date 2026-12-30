# Builds the Marketplace image: a snapshot in the DigitalOcean account that owns the token. Run it
# through build-image.sh, which fetches the Marketplace's own scripts first.
packer {
  required_plugins {
    digitalocean = {
      version = ">= 1.0.4"
      source  = "github.com/digitalocean/digitalocean"
    }
  }
}

variable "version" {
  type        = string
  description = "The Stream Vessel release in the image, without the v"
}

# Read from DIGITALOCEAN_TOKEN.
variable "token" {
  type      = string
  default   = env("DIGITALOCEAN_TOKEN")
  sensitive = true
}

source "digitalocean" "streamvessel" {
  api_token = var.token
  image     = "ubuntu-24-04-x64"
  region    = "nyc3"
  # The smallest disk, so the image fits every larger Droplet. Running it takes 2 GB of memory.
  size          = "s-1vcpu-1gb"
  ssh_username  = "root"
  snapshot_name = "streamvessel-${var.version}-${formatdate("YYYYMMDDhhmm", timestamp())}"
}

build {
  sources = ["source.digitalocean.streamvessel"]

  provisioner "shell" {
    inline = ["mkdir -p /root/streamvessel-files"]
  }

  provisioner "file" {
    source      = "${path.root}/files/"
    destination = "/root/streamvessel-files/"
  }

  provisioner "file" {
    source      = "${path.root}/../../compose.yaml"
    destination = "/root/streamvessel-files/compose.yaml"
  }

  provisioner "shell" {
    environment_vars = ["VERSION=${var.version}"]
    script           = "${path.root}/provision.sh"
  }

  # DigitalOcean's cleanup, then its check, which fails the build when the image would be refused.
  provisioner "shell" {
    scripts = [
      "${path.root}/marketplace-scripts/90-cleanup.sh",
      "${path.root}/marketplace-scripts/99-img-check.sh",
    ]
  }
}

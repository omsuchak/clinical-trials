"""Create (if needed) and upload a Hugging Face Space.

Usage: HF_TOKEN=... python3 deploy/push_space.py [--sdk static|docker] [<username>/<space-name>]
The static build (deploy/hf_static) runs on free hosting; Docker Spaces need a paid plan.
The token is read from the environment and never written to disk.
"""
from pathlib import Path
import argparse
import os

from huggingface_hub import HfApi

parser = argparse.ArgumentParser()
parser.add_argument("repo", nargs="?", default="osuchak/clinical-trials")
parser.add_argument("--sdk", choices=["static", "docker"], default="static")
args = parser.parse_args()
folder = Path(__file__).resolve().parent / ("hf_static" if args.sdk == "static" else "hf_space")
api = HfApi(token=os.environ.get("HF_TOKEN"))
api.create_repo(repo_id=args.repo, repo_type="space", space_sdk=args.sdk, exist_ok=True)
api.upload_folder(repo_id=args.repo, repo_type="space", folder_path=str(folder),
                  commit_message=os.environ.get("DEPLOY_MESSAGE", "Deploy dashboard"), delete_patterns=["*"])
host = args.repo.replace("/", "-").lower()
print(f"https://huggingface.co/spaces/{args.repo}")
print(f"https://{host}.static.hf.space/" if args.sdk == "static" else f"https://{host}.hf.space/dashboard/")

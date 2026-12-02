import os
import sys

# 確保專案根目錄在 sys.path（讓 `import config` / `import app` 於 pytest 可用）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
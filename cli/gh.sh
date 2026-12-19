login() {
  # This is interactive
  gh auth login
}
profiles(){
  gh auth status
}
rename-codespace() {
  gh codespace edit --codespace=$1 --display-name=$2

}
grant-risk(){
  gh auth refresh -s delete_repo
}

$1

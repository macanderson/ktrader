#!/bin/bash
# Stands in for `aws` on the machine of boot.sh: no AWS at all. `s3` and `s3api` work on the folder /s3, which
# the made-up S3 of made-up-s3.mjs serves to ClickHouse. Every call is written down: in the home of the user
# when there is one (the sign of life), and otherwise in the unit's log (the door).
if [[ -n ${HOME:-} && -w ${HOME:-} ]]; then echo "aws $*" >>"$HOME/aws-calls"; else echo "aws $*" >&2; fi
[[ $1 == s3 || $1 == s3api ]] || exit 0
what="$1 $2"
shift 2
paths=() bucket='' prefix=''
while (($#)); do
  case $1 in
    --only-show-errors | --no-paginate) ;;
    --bucket) bucket=$2 && shift ;;
    --prefix) prefix=$2 && shift ;;
    --*) shift ;;
    *) paths+=("${1/#s3:\/\///s3/}") ;;
  esac
  shift
done
case $what in
  "s3 cp") mkdir -p "$(dirname "${paths[1]}")" && cp "${paths[0]}" "${paths[1]}" ;;
  "s3 ls") find "${paths[0]}" -maxdepth 1 -type f -printf '%TY-%Tm-%Td %TH:%TM:00 %s %f\n' ;;
  "s3api list-objects-v2") find "/s3/$bucket/$prefix" -type f 2>/dev/null | head -n 1 | wc -l ;;
  *)
    echo "The stand-in for aws does not know: $what" >&2
    exit 252
    ;;
esac

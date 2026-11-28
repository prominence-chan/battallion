"""List answers the LLM judge accepted as new (not on the list), per question, for review/merging."""
import json, boto3
ddb = boto3.client("dynamodb", region_name="us-east-1")
kw = {"TableName": "battallion-judge", "FilterExpression": "begins_with(pk, :x)", "ExpressionAttributeValues": {":x": {"S": "x:"}}}
while True:
    r = ddb.scan(**kw)
    for it in r["Items"]:
        print(it["pk"]["S"])
        for e in json.loads(it["list"]["S"]):
            print(f"  {e['answer']} [{e['tier']}] <- {e.get('guess')!r} ({e.get('at', '')[:16]})  {e.get('note', '')}")
    if "LastEvaluatedKey" not in r:
        break
    kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]

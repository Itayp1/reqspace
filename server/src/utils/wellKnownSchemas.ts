/**
 * Built-in copies of schemas that WSDLs import from well-known absolute URLs, or by namespace only (no
 * schemaLocation): SOAP 1.1 encoding, xml.xsd, xmlmime, WS-Addressing 1.0, WS-Security utility and secext 1.0, and
 * XML Signature. Those URLs are often unreachable from the user's network (or serve a DOCTYPE, as xmldsig does), and
 * a namespace-only import of them otherwise leaves the schema set uncompilable.
 *
 * These are reduced, hand-written equivalents of the published schemas: the same target namespaces, global
 * components and content models for everything a payload or a derived type normally uses; wildcards are lax where
 * the original allows extension. They are only used when the bundle does not contain the real file.
 */

const XS = 'http://www.w3.org/2001/XMLSchema';

export interface WellKnownSchema { id: string; name: string; ns: string; urls: string[]; content: string }

const head = (ns: string, extra = '') => `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${XS}" targetNamespace="${ns}"${extra}>`;

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XML = `${head(XML_NS)}
  <xs:attribute name="lang"><xs:simpleType><xs:union memberTypes="xs:language"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value=""/></xs:restriction></xs:simpleType></xs:union></xs:simpleType></xs:attribute>
  <xs:attribute name="space"><xs:simpleType><xs:restriction base="xs:NCName"><xs:enumeration value="default"/><xs:enumeration value="preserve"/></xs:restriction></xs:simpleType></xs:attribute>
  <xs:attribute name="base" type="xs:anyURI"/>
  <xs:attribute name="id" type="xs:ID"/>
  <xs:attributeGroup name="specialAttrs"><xs:attribute ref="xml:base"/><xs:attribute ref="xml:lang"/><xs:attribute ref="xml:space"/><xs:attribute ref="xml:id"/></xs:attributeGroup>
</xs:schema>`;

const ENC_NS = 'http://schemas.xmlsoap.org/soap/encoding/';
const ENC_SIMPLE = ['duration', 'dateTime', 'time', 'date', 'gYearMonth', 'gYear', 'gMonthDay', 'gDay', 'gMonth', 'boolean', 'base64Binary', 'hexBinary',
  'float', 'double', 'anyURI', 'QName', 'string', 'normalizedString', 'token', 'language', 'Name', 'NMTOKEN', 'NCName', 'NMTOKENS', 'ID', 'IDREF',
  'ENTITY', 'IDREFS', 'ENTITIES', 'decimal', 'integer', 'nonPositiveInteger', 'negativeInteger', 'long', 'int', 'short', 'byte', 'nonNegativeInteger',
  'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte', 'positiveInteger'];
const SOAP_ENC = `${head(ENC_NS, ` xmlns:tns="${ENC_NS}"`)}
  <xs:attribute name="root"><xs:simpleType><xs:restriction base="xs:boolean"><xs:pattern value="0|1"/></xs:restriction></xs:simpleType></xs:attribute>
  <xs:attributeGroup name="commonAttributes"><xs:attribute name="id" type="xs:ID"/><xs:attribute name="href" type="xs:anyURI"/><xs:anyAttribute namespace="##other" processContents="lax"/></xs:attributeGroup>
  <xs:simpleType name="arrayCoordinate"><xs:restriction base="xs:string"/></xs:simpleType>
  <xs:attribute name="arrayType" type="xs:string"/>
  <xs:attribute name="offset" type="tns:arrayCoordinate"/>
  <xs:attributeGroup name="arrayAttributes"><xs:attribute ref="tns:arrayType"/><xs:attribute ref="tns:offset"/></xs:attributeGroup>
  <xs:attribute name="position" type="tns:arrayCoordinate"/>
  <xs:attributeGroup name="arrayMemberAttributes"><xs:attribute ref="tns:position"/></xs:attributeGroup>
  <xs:group name="Array"><xs:sequence><xs:any namespace="##any" minOccurs="0" maxOccurs="unbounded" processContents="lax"/></xs:sequence></xs:group>
  <xs:element name="Array" type="tns:Array"/>
  <xs:complexType name="Array"><xs:group ref="tns:Array" minOccurs="0"/><xs:attributeGroup ref="tns:arrayAttributes"/><xs:attributeGroup ref="tns:commonAttributes"/></xs:complexType>
  <xs:element name="Struct" type="tns:Struct"/>
  <xs:group name="Struct"><xs:sequence><xs:any namespace="##any" minOccurs="0" maxOccurs="unbounded" processContents="lax"/></xs:sequence></xs:group>
  <xs:complexType name="Struct"><xs:group ref="tns:Struct" minOccurs="0"/><xs:attributeGroup ref="tns:commonAttributes"/></xs:complexType>
  <xs:simpleType name="base64"><xs:restriction base="xs:base64Binary"/></xs:simpleType>
  <xs:element name="NOTATION" type="tns:NOTATION"/><xs:complexType name="NOTATION"><xs:simpleContent><xs:extension base="xs:QName"><xs:attributeGroup ref="tns:commonAttributes"/></xs:extension></xs:simpleContent></xs:complexType>
${ENC_SIMPLE.map((t) => `  <xs:element name="${t}" type="tns:${t}"/><xs:complexType name="${t}"><xs:simpleContent><xs:extension base="xs:${t}"><xs:attributeGroup ref="tns:commonAttributes"/></xs:extension></xs:simpleContent></xs:complexType>`).join('\n')}
  <xs:element name="anyType"/>
</xs:schema>`;

const MIME_NS = 'http://www.w3.org/2005/05/xmlmime';
const XMLMIME = `${head(MIME_NS, ` xmlns:xmime="${MIME_NS}"`)}
  <xs:attribute name="contentType"><xs:simpleType><xs:restriction base="xs:string"><xs:minLength value="3"/></xs:restriction></xs:simpleType></xs:attribute>
  <xs:attribute name="expectedContentTypes" type="xs:string"/>
  <xs:complexType name="base64Binary"><xs:simpleContent><xs:extension base="xs:base64Binary"><xs:attribute ref="xmime:contentType"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="hexBinary"><xs:simpleContent><xs:extension base="xs:hexBinary"><xs:attribute ref="xmime:contentType"/></xs:extension></xs:simpleContent></xs:complexType>
</xs:schema>`;

const WSA_NS = 'http://www.w3.org/2005/08/addressing';
const OTHER_ATTRS = '<xs:anyAttribute namespace="##other" processContents="lax"/>';
const attributed = (name: string, base: string) => `<xs:complexType name="${name}"><xs:simpleContent><xs:extension base="${base}">${OTHER_ATTRS}</xs:extension></xs:simpleContent></xs:complexType>`;
const WSA = `${head(WSA_NS, ` xmlns:tns="${WSA_NS}" elementFormDefault="qualified" attributeFormDefault="unqualified"`)}
  <xs:element name="EndpointReference" type="tns:EndpointReferenceType"/>
  <xs:complexType name="EndpointReferenceType"><xs:sequence><xs:element name="Address" type="tns:AttributedURIType"/><xs:element ref="tns:ReferenceParameters" minOccurs="0"/><xs:element ref="tns:Metadata" minOccurs="0"/><xs:any namespace="##other" processContents="lax" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>${OTHER_ATTRS}</xs:complexType>
  <xs:element name="ReferenceParameters" type="tns:ReferenceParametersType"/>
  <xs:complexType name="ReferenceParametersType"><xs:sequence><xs:any namespace="##any" processContents="lax" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>${OTHER_ATTRS}</xs:complexType>
  <xs:element name="Metadata" type="tns:MetadataType"/>
  <xs:complexType name="MetadataType"><xs:sequence><xs:any namespace="##any" processContents="lax" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>${OTHER_ATTRS}</xs:complexType>
  <xs:element name="MessageID" type="tns:AttributedURIType"/>
  <xs:element name="RelatesTo" type="tns:RelatesToType"/>
  <xs:complexType name="RelatesToType"><xs:simpleContent><xs:extension base="xs:anyURI"><xs:attribute name="RelationshipType" type="tns:RelationshipTypeOpenEnum" default="http://www.w3.org/2005/08/addressing/reply"/>${OTHER_ATTRS}</xs:extension></xs:simpleContent></xs:complexType>
  <xs:simpleType name="RelationshipTypeOpenEnum"><xs:union memberTypes="tns:RelationshipType xs:anyURI"/></xs:simpleType>
  <xs:simpleType name="RelationshipType"><xs:restriction base="xs:anyURI"><xs:enumeration value="http://www.w3.org/2005/08/addressing/reply"/></xs:restriction></xs:simpleType>
  <xs:element name="ReplyTo" type="tns:EndpointReferenceType"/>
  <xs:element name="From" type="tns:EndpointReferenceType"/>
  <xs:element name="FaultTo" type="tns:EndpointReferenceType"/>
  <xs:element name="To" type="tns:AttributedURIType"/>
  <xs:element name="Action" type="tns:AttributedURIType"/>
  ${attributed('AttributedURIType', 'xs:anyURI')}
  <xs:attribute name="IsReferenceParameter" type="xs:boolean"/>
  <xs:simpleType name="FaultCodesOpenEnumType"><xs:union memberTypes="tns:FaultCodesType xs:QName"/></xs:simpleType>
  <xs:simpleType name="FaultCodesType"><xs:restriction base="xs:QName">${['InvalidAddressingHeader', 'InvalidAddress', 'InvalidEPR', 'InvalidCardinality', 'MissingAddressInEPR', 'DuplicateMessageID', 'ActionMismatch',
    'MessageAddressingHeaderRequired', 'DestinationUnreachable', 'ActionNotSupported', 'EndpointUnavailable'].map((v) => `<xs:enumeration value="tns:${v}"/>`).join('')}</xs:restriction></xs:simpleType>
  <xs:element name="RetryAfter" type="tns:AttributedUnsignedLongType"/>
  ${attributed('AttributedUnsignedLongType', 'xs:unsignedLong')}
  <xs:element name="ProblemHeaderQName" type="tns:AttributedQNameType"/>
  ${attributed('AttributedQNameType', 'xs:QName')}
  <xs:element name="ProblemIRI" type="tns:AttributedURIType"/>
  <xs:element name="ProblemAction" type="tns:ProblemActionType"/>
  <xs:complexType name="ProblemActionType"><xs:sequence><xs:element ref="tns:Action" minOccurs="0"/><xs:element name="SoapAction" minOccurs="0" type="xs:anyURI"/></xs:sequence>${OTHER_ATTRS}</xs:complexType>
</xs:schema>`;

const WSU_NS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const WSU = `${head(WSU_NS, ` xmlns:wsu="${WSU_NS}" elementFormDefault="qualified" attributeFormDefault="unqualified"`)}
  <xs:attribute name="Id" type="xs:ID"/>
  <xs:attributeGroup name="commonAtts"><xs:attribute ref="wsu:Id"/>${OTHER_ATTRS}</xs:attributeGroup>
  <xs:complexType name="AttributedDateTime"><xs:simpleContent><xs:extension base="xs:string"><xs:attributeGroup ref="wsu:commonAtts"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="AttributedURI"><xs:simpleContent><xs:extension base="xs:anyURI"><xs:attributeGroup ref="wsu:commonAtts"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="TimestampType"><xs:sequence><xs:element ref="wsu:Created" minOccurs="0"/><xs:element ref="wsu:Expires" minOccurs="0"/><xs:choice minOccurs="0" maxOccurs="unbounded"><xs:any namespace="##other" processContents="lax"/></xs:choice></xs:sequence><xs:attributeGroup ref="wsu:commonAtts"/></xs:complexType>
  <xs:element name="Timestamp" type="wsu:TimestampType"/>
  <xs:element name="Expires" type="wsu:AttributedDateTime"/>
  <xs:element name="Created" type="wsu:AttributedDateTime"/>
</xs:schema>`;

const WSSE_NS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const LAX_ANY = '<xs:any processContents="lax" minOccurs="0" maxOccurs="unbounded"/>';
const WSSE = `${head(WSSE_NS, ` xmlns:wsse="${WSSE_NS}" xmlns:wsu="${WSU_NS}" elementFormDefault="qualified" attributeFormDefault="unqualified"`)}
  <xs:import namespace="${WSU_NS}" schemaLocation="${WSU_NS}"/>
  <xs:complexType name="AttributedString"><xs:simpleContent><xs:extension base="xs:string"><xs:attribute ref="wsu:Id"/>${OTHER_ATTRS}</xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="PasswordString"><xs:simpleContent><xs:extension base="wsse:AttributedString"><xs:attribute name="Type" type="xs:anyURI"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="EncodedString"><xs:simpleContent><xs:extension base="wsse:AttributedString"><xs:attribute name="EncodingType" type="xs:anyURI"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="UsernameTokenType"><xs:sequence><xs:element name="Username" type="wsse:AttributedString"/>${LAX_ANY}</xs:sequence><xs:attribute ref="wsu:Id"/>${OTHER_ATTRS}</xs:complexType>
  <xs:complexType name="BinarySecurityTokenType"><xs:simpleContent><xs:extension base="wsse:EncodedString"><xs:attribute name="ValueType" type="xs:anyURI"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:complexType name="KeyIdentifierType"><xs:simpleContent><xs:extension base="wsse:EncodedString"><xs:attribute name="ValueType" type="xs:anyURI"/></xs:extension></xs:simpleContent></xs:complexType>
  <xs:simpleType name="tUsage"><xs:list itemType="xs:anyURI"/></xs:simpleType>
  <xs:attribute name="Usage" type="wsse:tUsage"/>
  <xs:complexType name="ReferenceType"><xs:attribute name="URI" type="xs:anyURI"/><xs:attribute name="ValueType" type="xs:anyURI"/>${OTHER_ATTRS}</xs:complexType>
  <xs:complexType name="EmbeddedType"><xs:choice minOccurs="0" maxOccurs="unbounded"><xs:any processContents="lax"/></xs:choice><xs:attribute name="ValueType" type="xs:anyURI"/>${OTHER_ATTRS}</xs:complexType>
  <xs:complexType name="SecurityTokenReferenceType"><xs:choice minOccurs="0" maxOccurs="unbounded"><xs:any processContents="lax"/></xs:choice><xs:attribute ref="wsu:Id"/><xs:attribute ref="wsse:Usage"/>${OTHER_ATTRS}</xs:complexType>
  <xs:complexType name="SecurityHeaderType"><xs:sequence>${LAX_ANY}</xs:sequence>${OTHER_ATTRS}</xs:complexType>
  <xs:complexType name="TransformationParametersType"><xs:sequence>${LAX_ANY}</xs:sequence>${OTHER_ATTRS}</xs:complexType>
  <xs:element name="UsernameToken" type="wsse:UsernameTokenType"/>
  <xs:element name="BinarySecurityToken" type="wsse:BinarySecurityTokenType"/>
  <xs:element name="Reference" type="wsse:ReferenceType"/>
  <xs:element name="Embedded" type="wsse:EmbeddedType"/>
  <xs:element name="KeyIdentifier" type="wsse:KeyIdentifierType"/>
  <xs:element name="SecurityTokenReference" type="wsse:SecurityTokenReferenceType"/>
  <xs:element name="Security" type="wsse:SecurityHeaderType"/>
  <xs:element name="TransformationParameters" type="wsse:TransformationParametersType"/>
  <xs:element name="Password" type="wsse:PasswordString"/>
  <xs:element name="Nonce" type="wsse:EncodedString"/>
</xs:schema>`;

const DS_NS = 'http://www.w3.org/2000/09/xmldsig#';
const ID = '<xs:attribute name="Id" type="xs:ID"/>';
const alg = (name: string, inner: string) => `<xs:complexType name="${name}" mixed="true"><xs:sequence>${inner}<xs:any namespace="##other" processContents="lax" minOccurs="0" maxOccurs="unbounded"/></xs:sequence><xs:attribute name="Algorithm" type="xs:anyURI" use="required"/></xs:complexType>`;
const DSIG = `${head(DS_NS, ` xmlns:ds="${DS_NS}" elementFormDefault="qualified"`)}
  <xs:simpleType name="CryptoBinary"><xs:restriction base="xs:base64Binary"/></xs:simpleType>
  <xs:element name="Signature" type="ds:SignatureType"/>
  <xs:complexType name="SignatureType"><xs:sequence><xs:element ref="ds:SignedInfo"/><xs:element ref="ds:SignatureValue"/><xs:element ref="ds:KeyInfo" minOccurs="0"/><xs:element ref="ds:Object" minOccurs="0" maxOccurs="unbounded"/></xs:sequence>${ID}</xs:complexType>
  <xs:element name="SignatureValue" type="ds:SignatureValueType"/>
  <xs:complexType name="SignatureValueType"><xs:simpleContent><xs:extension base="xs:base64Binary">${ID}</xs:extension></xs:simpleContent></xs:complexType>
  <xs:element name="SignedInfo" type="ds:SignedInfoType"/>
  <xs:complexType name="SignedInfoType"><xs:sequence><xs:element ref="ds:CanonicalizationMethod"/><xs:element ref="ds:SignatureMethod"/><xs:element ref="ds:Reference" maxOccurs="unbounded"/></xs:sequence>${ID}</xs:complexType>
  <xs:element name="CanonicalizationMethod" type="ds:CanonicalizationMethodType"/>
  ${alg('CanonicalizationMethodType', '')}
  <xs:element name="SignatureMethod" type="ds:SignatureMethodType"/>
  ${alg('SignatureMethodType', '<xs:element name="HMACOutputLength" minOccurs="0" type="ds:HMACOutputLengthType"/>')}
  <xs:simpleType name="HMACOutputLengthType"><xs:restriction base="xs:integer"/></xs:simpleType>
  <xs:element name="Reference" type="ds:ReferenceType"/>
  <xs:complexType name="ReferenceType"><xs:sequence><xs:element ref="ds:Transforms" minOccurs="0"/><xs:element ref="ds:DigestMethod"/><xs:element ref="ds:DigestValue"/></xs:sequence>${ID}<xs:attribute name="URI" type="xs:anyURI"/><xs:attribute name="Type" type="xs:anyURI"/></xs:complexType>
  <xs:element name="Transforms" type="ds:TransformsType"/>
  <xs:complexType name="TransformsType"><xs:sequence><xs:element ref="ds:Transform" maxOccurs="unbounded"/></xs:sequence></xs:complexType>
  <xs:element name="Transform" type="ds:TransformType"/>
  <xs:complexType name="TransformType" mixed="true"><xs:choice minOccurs="0" maxOccurs="unbounded"><xs:any namespace="##other" processContents="lax"/><xs:element name="XPath" type="xs:string"/></xs:choice><xs:attribute name="Algorithm" type="xs:anyURI" use="required"/></xs:complexType>
  <xs:element name="DigestMethod" type="ds:DigestMethodType"/>
  ${alg('DigestMethodType', '')}
  <xs:element name="DigestValue" type="ds:DigestValueType"/>
  <xs:simpleType name="DigestValueType"><xs:restriction base="xs:base64Binary"/></xs:simpleType>
  <xs:element name="KeyInfo" type="ds:KeyInfoType"/>
  <xs:complexType name="KeyInfoType" mixed="true"><xs:choice maxOccurs="unbounded"><xs:element ref="ds:KeyName"/><xs:element ref="ds:KeyValue"/><xs:element ref="ds:RetrievalMethod"/><xs:element ref="ds:X509Data"/><xs:element ref="ds:PGPData"/><xs:element ref="ds:SPKIData"/><xs:element ref="ds:MgmtData"/><xs:any processContents="lax" namespace="##other"/></xs:choice>${ID}</xs:complexType>
  <xs:element name="KeyName" type="xs:string"/>
  <xs:element name="MgmtData" type="xs:string"/>
  <xs:element name="KeyValue" type="ds:KeyValueType"/>
  <xs:complexType name="KeyValueType" mixed="true"><xs:choice><xs:element ref="ds:DSAKeyValue"/><xs:element ref="ds:RSAKeyValue"/><xs:any namespace="##other" processContents="lax"/></xs:choice></xs:complexType>
  <xs:element name="RetrievalMethod" type="ds:RetrievalMethodType"/>
  <xs:complexType name="RetrievalMethodType"><xs:sequence><xs:element ref="ds:Transforms" minOccurs="0"/></xs:sequence><xs:attribute name="URI" type="xs:anyURI"/><xs:attribute name="Type" type="xs:anyURI"/></xs:complexType>
  <xs:element name="X509Data" type="ds:X509DataType"/>
  <xs:complexType name="X509DataType"><xs:sequence maxOccurs="unbounded"><xs:choice><xs:element name="X509IssuerSerial" type="ds:X509IssuerSerialType"/><xs:element name="X509SKI" type="xs:base64Binary"/><xs:element name="X509SubjectName" type="xs:string"/><xs:element name="X509Certificate" type="xs:base64Binary"/><xs:element name="X509CRL" type="xs:base64Binary"/><xs:any namespace="##other" processContents="lax"/></xs:choice></xs:sequence></xs:complexType>
  <xs:complexType name="X509IssuerSerialType"><xs:sequence><xs:element name="X509IssuerName" type="xs:string"/><xs:element name="X509SerialNumber" type="xs:integer"/></xs:sequence></xs:complexType>
  <xs:element name="PGPData" type="ds:PGPDataType"/>
  <xs:complexType name="PGPDataType"><xs:sequence><xs:element name="PGPKeyID" type="xs:base64Binary" minOccurs="0"/><xs:element name="PGPKeyPacket" type="xs:base64Binary" minOccurs="0"/><xs:any namespace="##other" processContents="lax" minOccurs="0" maxOccurs="unbounded"/></xs:sequence></xs:complexType>
  <xs:element name="SPKIData" type="ds:SPKIDataType"/>
  <xs:complexType name="SPKIDataType"><xs:sequence maxOccurs="unbounded"><xs:element name="SPKISexp" type="xs:base64Binary"/><xs:any namespace="##other" processContents="lax" minOccurs="0"/></xs:sequence></xs:complexType>
  <xs:element name="Object" type="ds:ObjectType"/>
  <xs:complexType name="ObjectType" mixed="true"><xs:sequence minOccurs="0" maxOccurs="unbounded"><xs:any namespace="##any" processContents="lax"/></xs:sequence>${ID}<xs:attribute name="MimeType" type="xs:string"/><xs:attribute name="Encoding" type="xs:anyURI"/></xs:complexType>
  <xs:element name="Manifest" type="ds:ManifestType"/>
  <xs:complexType name="ManifestType"><xs:sequence><xs:element ref="ds:Reference" maxOccurs="unbounded"/></xs:sequence>${ID}</xs:complexType>
  <xs:element name="SignatureProperties" type="ds:SignaturePropertiesType"/>
  <xs:complexType name="SignaturePropertiesType"><xs:sequence><xs:element ref="ds:SignatureProperty" maxOccurs="unbounded"/></xs:sequence>${ID}</xs:complexType>
  <xs:element name="SignatureProperty" type="ds:SignaturePropertyType"/>
  <xs:complexType name="SignaturePropertyType" mixed="true"><xs:choice maxOccurs="unbounded"><xs:any namespace="##other" processContents="lax"/></xs:choice><xs:attribute name="Target" type="xs:anyURI" use="required"/>${ID}</xs:complexType>
  <xs:element name="DSAKeyValue" type="ds:DSAKeyValueType"/>
  <xs:complexType name="DSAKeyValueType"><xs:sequence><xs:element name="P" type="ds:CryptoBinary" minOccurs="0"/><xs:element name="Q" type="ds:CryptoBinary" minOccurs="0"/><xs:element name="G" type="ds:CryptoBinary" minOccurs="0"/><xs:element name="Y" type="ds:CryptoBinary"/><xs:element name="J" type="ds:CryptoBinary" minOccurs="0"/><xs:element name="Seed" type="ds:CryptoBinary" minOccurs="0"/><xs:element name="PgenCounter" type="ds:CryptoBinary" minOccurs="0"/></xs:sequence></xs:complexType>
  <xs:element name="RSAKeyValue" type="ds:RSAKeyValueType"/>
  <xs:complexType name="RSAKeyValueType"><xs:sequence><xs:element name="Modulus" type="ds:CryptoBinary"/><xs:element name="Exponent" type="ds:CryptoBinary"/></xs:sequence></xs:complexType>
</xs:schema>`;

// ASMX DataSets (<s:element ref="s:schema"/><s:any/>) reference the XSD namespace's own `schema` element: a stub with
// skip-wildcard content stands in for it (its content is an inline schema, never checked).
const XSD_STUB = `${head(XS)}
  <xs:element name="schema"><xs:complexType mixed="true"><xs:sequence><xs:any processContents="skip" minOccurs="0" maxOccurs="unbounded"/></xs:sequence><xs:anyAttribute processContents="skip"/></xs:complexType></xs:element>
</xs:schema>`;

export const WELL_KNOWN_SCHEMAS: WellKnownSchema[] = [
  { id: 'wk-xsd', name: 'XMLSchema.xsd', ns: XS, urls: [], content: XSD_STUB },
  { id: 'wk-soap-encoding', name: 'soap-encoding.xsd', ns: ENC_NS, urls: [ENC_NS], content: SOAP_ENC },
  { id: 'wk-xml', name: 'xml.xsd', ns: XML_NS, urls: ['http://www.w3.org/2001/xml.xsd', 'http://www.w3.org/2009/01/xml.xsd', 'http://www.w3.org/XML/1998/namespace'], content: XML },
  { id: 'wk-xmlmime', name: 'xmlmime.xsd', ns: MIME_NS, urls: [MIME_NS, 'http://www.w3.org/2005/05/xmlmime.xsd'], content: XMLMIME },
  { id: 'wk-ws-addr', name: 'ws-addr.xsd', ns: WSA_NS, urls: ['http://www.w3.org/2006/03/addressing/ws-addr.xsd', 'http://www.w3.org/2005/08/addressing/ws-addr.xsd', WSA_NS], content: WSA },
  { id: 'wk-wsu', name: 'oasis-200401-wss-wssecurity-utility-1.0.xsd', ns: WSU_NS, urls: [WSU_NS], content: WSU },
  { id: 'wk-wsse', name: 'oasis-200401-wss-wssecurity-secext-1.0.xsd', ns: WSSE_NS, urls: [WSSE_NS], content: WSSE },
  { id: 'wk-xmldsig', name: 'xmldsig-core-schema.xsd', ns: DS_NS, urls: ['http://www.w3.org/TR/2002/REC-xmldsig-core-20020212/xmldsig-core-schema.xsd', 'http://www.w3.org/TR/xmldsig-core/xmldsig-core-schema.xsd', 'http://www.w3.org/TR/xmldsig-core1/xmldsig-core-schema.xsd', DS_NS], content: DSIG },
];

/** Scheme, trailing slash and fragment do not matter (https://www.w3.org/2001/xml.xsd is the same file). */
const norm = (u: string) => u.trim().replace(/^https?:\/\//i, '').replace(/[#/]+$/, '').toLowerCase();

export function wellKnownByUrl(url: string): WellKnownSchema | undefined {
  const n = norm(url);
  return WELL_KNOWN_SCHEMAS.find((s) => s.urls.some((u) => norm(u) === n));
}

/** A relative schemaLocation whose file name is one of the published files (xmldsig-core-schema.xsd, xml.xsd ...). */
export function wellKnownByFileName(name: string): WellKnownSchema | undefined {
  const n = name.toLowerCase();
  return n.endsWith('.xsd') ? WELL_KNOWN_SCHEMAS.find((s) => s.urls.some((u) => u.toLowerCase().endsWith(`/${n}`))) : undefined;
}

export function wellKnownByNs(ns: string): WellKnownSchema | undefined {
  return WELL_KNOWN_SCHEMAS.find((s) => s.ns === ns);
}
